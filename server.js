
require('dotenv').config();

const express = require('express');
const cors = require('cors');
const { rateLimit } = require('express-rate-limit');
const { createClient } = require('@supabase/supabase-js');
const crypto = require('node:crypto');
const { promisify } = require('node:util');

const app = express();
// Render forwards client IPs through its proxy. Keep this hop count aligned
// with the actual Render proxy chain; do not set trust proxy to `true`.
app.set('trust proxy', 1);
const PORT = Number(process.env.PORT) || 3000;
const GAME_RUN_SECRET = process.env.GAME_RUN_SECRET;
const PLAYER_SESSION_SECRET = process.env.PLAYER_SESSION_SECRET || GAME_RUN_SECRET;
const MAX_RUN_AGE_MS = 6 * 60 * 60 * 1000;
const PLAYER_SESSION_AGE_MS = 3650 * 24 * 60 * 60 * 1000;
const MAX_SCORE_PER_SECOND = 300;
const SCORE_TIME_TOLERANCE_SECONDS = 5;
const scrypt = promisify(crypto.scrypt);

// Supabase connection
const supabase = createClient(
  process.env.SUPABASE_URL,
  process.env.SUPABASE_SECRET_KEY
);
async function testSupabaseConnection() {
  const { data, error } = await supabase
    .from('scores')
    .select('id')
    .limit(1);

  if (error) {
    console.log('Supabase Connection Failed:', error.message);
  } else {
    console.log('Supabase Database Connected Successfully!');
  }
}

testSupabaseConnection();

// Middleware
const allowedOrigins = (process.env.FRONTEND_ORIGINS || 'http://localhost:5173')
  .split(',')
  .map((origin) => origin.trim().replace(/\/$/, ''))
  .filter(Boolean);

app.use(cors({
  origin(origin, callback) {
    // Allow non-browser clients, configured frontend origins, and local Vite
    // development servers (which may use 5174 or another free port).
    const isLocalDevelopmentOrigin = /^http:\/\/(localhost|127\.0\.0\.1):\d+$/.test(
      (origin || '').replace(/\/$/, '')
    );
    if (!origin || allowedOrigins.includes(origin.replace(/\/$/, '')) || isLocalDevelopmentOrigin) {
      return callback(null, true);
    }
    return callback(new Error('Origin not allowed by CORS'));
  }
}));

const scoreSubmissionLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: 5,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    success: false,
    message: 'Too many score submissions. Please try again in one minute.'
  }
});

const runCreationLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: 20,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    success: false,
    message: 'Too many game runs started. Please wait a minute and try again.'
  }
});

const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 12,
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, message: 'Too many account attempts. Please wait and try again.' }
});

// Apply this before JSON parsing so even malformed POST requests count.
app.use('/scores', (req, res, next) => {
  if (req.method !== 'POST') return next();
  return scoreSubmissionLimiter(req, res, next);
});
app.use('/auth', authLimiter);
app.use('/players/register', authLimiter);

app.use(express.json({ limit: '10kb' }));

function signedToken(payload, secret) {
  const encoded = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const signature = crypto.createHmac('sha256', secret).update(encoded).digest('base64url');
  return `${encoded}.${signature}`;
}

function readSignedToken(token, secret) {
  if (typeof token !== 'string' || token.length > 2048) return null;
  const [encoded, signature, extra] = token.split('.');
  if (!encoded || !signature || extra) return null;
  const expected = crypto.createHmac('sha256', secret).update(encoded).digest();
  let received;
  try { received = Buffer.from(signature, 'base64url'); } catch { return null; }
  if (received.length !== expected.length || !crypto.timingSafeEqual(received, expected)) return null;
  try { return JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')); } catch { return null; }
}

// Register a new player using a unique username only.
app.post('/players/register', async (req, res) => {
  try {
    if (!PLAYER_SESSION_SECRET || PLAYER_SESSION_SECRET.length < 32) {
      return res.status(503).json({
        success: false,
        message: 'Player session verification is not configured.'
      });
    }

    const { player_name } = req.body || {};

    if (typeof player_name !== 'string') {
      return res.status(400).json({
        success: false,
        message: 'Please enter a valid player name.'
      });
    }

    const cleanName = player_name.trim();

    if (!/^[a-zA-Z0-9_]{3,16}$/.test(cleanName)) {
      return res.status(400).json({
        success: false,
        message: 'Name must be 3–16 characters and contain only letters, numbers, or underscores.'
      });
    }

    const normalizedName = cleanName.toLowerCase();

    const { data: player, error } = await supabase
      .from('players')
      .insert({
        player_name: cleanName,
        normalized_name: normalizedName
      })
      .select('id, player_name')
      .single();

    if (error) {
      if (error.code === '23505') {
        return res.status(409).json({
          success: false,
          message: 'Name already exists. Please choose another.'
        });
      }

      throw error;
    }

    const player_token = signedToken({
      player_id: player.id,
      player_name: player.player_name,
      expires_at: Date.now() + PLAYER_SESSION_AGE_MS
    }, PLAYER_SESSION_SECRET);

    return res.status(201).json({
      success: true,
      message: 'Player name registered successfully!',
      player_token,
      player
    });

  } catch (error) {
    console.error('Player Registration Error:', error.message);

    return res.status(500).json({
      success: false,
      message: 'Could not register player name.'
    });
  }
});

function createPlayerSession(account) {
  const now = Date.now();
  return signedToken({ account_id: account.id, username: account.username, expires_at: now + PLAYER_SESSION_AGE_MS }, PLAYER_SESSION_SECRET);
}

function authenticatePlayer(req, res, next) {
  if (!PLAYER_SESSION_SECRET || PLAYER_SESSION_SECRET.length < 32) {
    return res.status(503).json({ success: false, message: 'Player session authentication is not configured on the server' });
  }
  const header = req.get('authorization') || '';
  const session = readSignedToken(header.startsWith('Bearer ') ? header.slice(7) : '', PLAYER_SESSION_SECRET);
  if (!session || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(session.account_id || '') ||
      typeof session.username !== 'string' || !Number.isSafeInteger(session.expires_at) || session.expires_at < Date.now()) {
    return res.status(401).json({ success: false, message: 'Please log in to continue.' });
  }
  req.player = { id: session.account_id, username: session.username };
  return next();
}



function issueRunToken(player) {
  const run_id = crypto.randomUUID();

  const token = signedToken({
    run_id,
    player_id: player.id,
    player_name: player.player_name,
    started_at: Date.now()
  }, GAME_RUN_SECRET);

  return { run_id, token };
}



function verifyRunToken(token) {
  const payload = readSignedToken(token, GAME_RUN_SECRET);

  if (
    !payload ||
    typeof payload.run_id !== 'string' ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(payload.run_id) ||
    !Number.isSafeInteger(payload.player_id) ||
    typeof payload.player_name !== 'string' ||
    !Number.isSafeInteger(payload.started_at)
  ) {
    return null;
  }

  const elapsedMs = Date.now() - payload.started_at;

  if (elapsedMs < 0 || elapsedMs > MAX_RUN_AGE_MS) {
    return null;
  }

  return {
    run_id: payload.run_id,
    player_id: payload.player_id,
    player_name: payload.player_name,
    elapsed_seconds: Math.floor(elapsedMs / 1000)
  };
}



// Home API
app.get('/', (req, res) => {
  res.json({
    message: 'Space Dodge Backend is running!'
  });
});

app.post('/auth/register', async (req, res) => {
  try {
    const { username, password } = req.body || {};
    const cleanUsername = typeof username === 'string' ? username.trim() : '';
    if (!/^[A-Za-z0-9_]{3,20}$/.test(cleanUsername)) {
      return res.status(400).json({ success: false, message: 'Use 3–20 letters, numbers, or underscores for your username.' });
    }
    if (typeof password !== 'string' || password.length < 10 || Buffer.byteLength(password, 'utf8') > 128) {
      return res.status(400).json({ success: false, message: 'Password must be at least 10 characters and no more than 128 bytes.' });
    }
    if (!PLAYER_SESSION_SECRET || PLAYER_SESSION_SECRET.length < 32) {
      return res.status(503).json({ success: false, message: 'Player session authentication is not configured on the server' });
    }
    const salt = crypto.randomBytes(16).toString('base64url');
    const passwordHash = (await scrypt(password, salt, 64, {
      N: 1 << 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024
    })).toString('base64url');
    const { data: account, error } = await supabase.from('player_accounts')
      .insert({ username: cleanUsername, password_salt: salt, password_hash: passwordHash })
      .select('id, username').single();
    if (error?.code === '23505') {
      return res.status(409).json({ success: false, message: 'This username is already taken. Please choose another username.' });
    }
    if (error) throw error;
    return res.status(201).json({ success: true, account, session_token: createPlayerSession(account) });
  } catch (error) {
    console.error('Account Registration Error:', error.message);
    return res.status(500).json({ success: false, message: 'Could not create your account. Please try again.' });
  }
});

app.post('/auth/login', async (req, res) => {
  try {
    const { username, password } = req.body || {};
    const cleanUsername = typeof username === 'string' ? username.trim() : '';
    if (!/^[A-Za-z0-9_]{3,20}$/.test(cleanUsername) || typeof password !== 'string' || Buffer.byteLength(password, 'utf8') > 128) {
      return res.status(400).json({ success: false, message: 'Enter a valid username and password.' });
    }
    if (!PLAYER_SESSION_SECRET || PLAYER_SESSION_SECRET.length < 32) {
      return res.status(503).json({ success: false, message: 'Player session authentication is not configured on the server' });
    }
    const { data: account, error } = await supabase.from('player_accounts')
      .select('id, username, password_salt, password_hash')
      .eq('username_key', cleanUsername.toLowerCase()).maybeSingle();
    if (error) throw error;
    if (!account) return res.status(401).json({ success: false, message: 'Incorrect username or password.' });
    const attemptedHash = (await scrypt(password, account.password_salt, 64, {
      N: 1 << 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024
    })).toString('base64url');
    const expected = Buffer.from(account.password_hash);
    const received = Buffer.from(attemptedHash);
    if (expected.length !== received.length || !crypto.timingSafeEqual(expected, received)) {
      return res.status(401).json({ success: false, message: 'Incorrect username or password.' });
    }
    const publicAccount = { id: account.id, username: account.username };
    return res.json({ success: true, account: publicAccount, session_token: createPlayerSession(publicAccount) });
  } catch (error) {
    console.error('Account Login Error:', error.message);
    return res.status(500).json({ success: false, message: 'Could not log in. Please try again.' });
  }
});

 
// Create a signed game run token for a registered player.
app.post('/runs', runCreationLimiter, async (req, res) => {
  try {
    if (!GAME_RUN_SECRET || GAME_RUN_SECRET.length < 32) {
      return res.status(503).json({
        success: false,
        message: 'Game run verification is not configured on the server'
      });
    }

    const { player_token } = req.body || {};

    if (!player_token) {
      return res.status(401).json({
        success: false,
        message: 'Player verification is required. Please choose your name again.'
      });
    }

    const playerPayload = readSignedToken(
      player_token,
       PLAYER_SESSION_SECRET
    );

   
if (
  !playerPayload ||
  !Number.isSafeInteger(playerPayload.player_id) ||
  typeof playerPayload.player_name !== 'string' ||
  !Number.isSafeInteger(playerPayload.expires_at) ||
  playerPayload.expires_at < Date.now()
) {
  return res.status(401).json({
    success: false,
    message: 'Invalid or expired player verification. Please choose your name again.'
  });
}


    const { data: player, error } = await supabase
      .from('players')
      .select('id, player_name')
      .eq('id', playerPayload.player_id)
      .single();

    if (error || !player) {
      return res.status(401).json({
        success: false,
        message: 'Player not found. Please choose another name.'
      });
    }

    const { run_id, token } = issueRunToken(player);

    return res.status(201).json({
      success: true,
      run_id,
      run_token: token
    });

  } catch (error) {
    console.error('Create Game Run Error:', error.message);

    return res.status(500).json({
      success: false,
      message: 'Could not create game run'
    });
  }
});


 
// Save Verified Player Score API
app.post('/scores', async (req, res) => {
  try {
    if (!GAME_RUN_SECRET || GAME_RUN_SECRET.length < 32) {
      return res.status(503).json({
        success: false,
        message: 'Game run verification is not configured on the server'
      });
    }

    const { score, survival_time, run_token } = req.body || {};

    if (
      !Number.isSafeInteger(score) ||
      score < 0 ||
      !Number.isSafeInteger(survival_time) ||
      survival_time < 0
    ) {
      return res.status(400).json({
        success: false,
        message: 'Invalid score data'
      });
    }

    const run = verifyRunToken(run_token);

    if (!run) {
      return res.status(400).json({
        success: false,
        message: 'Invalid game run. Please start a new game.'
      });
    }

    if (
      survival_time > run.elapsed_seconds + SCORE_TIME_TOLERANCE_SECONDS ||
      score > Math.max(100, survival_time * MAX_SCORE_PER_SECOND)
    ) {
      return res.status(400).json({
        success: false,
        message: 'Score does not match the verified game run time'
      });
    }

    const { data: player, error: playerError } = await supabase
      .from('players')
      .select('id, player_name')
      .eq('id', run.player_id)
      .single();

    if (playerError || !player) {
      return res.status(401).json({
        success: false,
        message: 'Player verification failed.'
      });
    }

     const { data, error } = await supabase
    .from('scores')
    .upsert({
        player_id: player.id,
        player_name: player.player_name,
        score,
        survival_time,
        run_id: run.run_id,
        created_at: new Date().toISOString()
    }, {
        onConflict: 'player_id'
    })
    .select('id, player_id, player_name, score, survival_time, created_at, run_id')
    .single();

    if (error) {
      if (error.code === '23505') {
        return res.status(409).json({
          success: false,
          message: 'This game run has already submitted a score'
        });
      }

      throw error;
    }

    return res.status(201).json({
      success: true,
      message: 'Player score saved successfully!',
      data
    });

  } catch (error) {
    console.error('Save Score Error:', error.message);

    return res.status(500).json({
      success: false,
      message: 'Could not save score'
    });
  }
});



// Get Leaderboard API
app.get('/leaderboard', async (req, res) => {
  try {
    
const { data, error } = await supabase
    .from('scores')
    .select('id, player_id, player_name, score, survival_time, created_at, run_id')
    .not('player_id', 'is', null)
    .order('score', { ascending: false })
    .order('created_at', { ascending: true })
    .limit(10);

    if (error) {
      throw error;
    }

    return res.json({
      success: true,
      leaderboard: data
    });

  } catch (error) {
    console.error('Leaderboard Error:', error.message);

    return res.status(500).json({
      success: false,
      message: 'Could not load leaderboard'
    });
  }
});





// Keep parser errors in the API's JSON response format.
app.use((error, req, res, next) => {
  if (error.type === 'entity.too.large') {
    return res.status(413).json({
      success: false,
      message: 'Request body is too large'
    });
  }

  if (error.type === 'entity.parse.failed') {
    return res.status(400).json({
      success: false,
      message: 'Invalid JSON request body'
    });
  }

  return next(error);
});

// Start Server
app.listen(PORT, () => {
  console.log(
    `Space Dodge Backend listening on port ${PORT}`
  );
});
