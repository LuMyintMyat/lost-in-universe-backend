
require('dotenv').config();

const express = require('express');
const cors = require('cors');
const { rateLimit } = require('express-rate-limit');
const { createClient } = require('@supabase/supabase-js');
const crypto = require('node:crypto');

const app = express();
// Render forwards client IPs through its proxy. Keep this hop count aligned
// with the actual Render proxy chain; do not set trust proxy to `true`.
app.set('trust proxy', 1);
const PORT = Number(process.env.PORT) || 3000;
const GAME_RUN_SECRET = process.env.GAME_RUN_SECRET;
const MAX_RUN_AGE_MS = 6 * 60 * 60 * 1000;
const MAX_SCORE_PER_SECOND = 300;
const SCORE_TIME_TOLERANCE_SECONDS = 5;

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

// Apply this before JSON parsing so even malformed POST requests count.
app.use('/scores', (req, res, next) => {
  if (req.method !== 'POST') return next();
  return scoreSubmissionLimiter(req, res, next);
});

app.use(express.json({ limit: '10kb' }));

function issueRunToken() {
  const run_id = crypto.randomUUID();
  const payload = Buffer.from(JSON.stringify({
    run_id,
    started_at: Date.now()
  })).toString('base64url');
  const signature = crypto
    .createHmac('sha256', GAME_RUN_SECRET)
    .update(payload)
    .digest('base64url');

  return { run_id, token: `${payload}.${signature}` };
}

function verifyRunToken(token) {
  if (typeof token !== 'string' || token.length > 1024) return null;

  const parts = token.split('.');
  if (parts.length !== 2) return null;

  const [payloadPart, signaturePart] = parts;
  const expectedSignature = crypto
    .createHmac('sha256', GAME_RUN_SECRET)
    .update(payloadPart)
    .digest();
  let receivedSignature;
  try {
    receivedSignature = Buffer.from(signaturePart, 'base64url');
  } catch {
    return null;
  }
  if (
    receivedSignature.length !== expectedSignature.length ||
    !crypto.timingSafeEqual(receivedSignature, expectedSignature)
  ) return null;

  try {
    const payload = JSON.parse(Buffer.from(payloadPart, 'base64url').toString('utf8'));
    if (
      typeof payload.run_id !== 'string' ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(payload.run_id) ||
      !Number.isSafeInteger(payload.started_at)
    ) return null;

    const elapsedMs = Date.now() - payload.started_at;
    if (elapsedMs < 0 || elapsedMs > MAX_RUN_AGE_MS) return null;
    return { run_id: payload.run_id, elapsed_seconds: Math.floor(elapsedMs / 1000) };
  } catch {
    return null;
  }
}

// Home API
app.get('/', (req, res) => {
  res.json({
    message: 'Space Dodge Backend is running!'
  });
});

// Create a signed, server-issued token for one game run.
app.post('/runs', runCreationLimiter, (req, res) => {
  if (!GAME_RUN_SECRET || GAME_RUN_SECRET.length < 32) {
    return res.status(503).json({
      success: false,
      message: 'Game run verification is not configured on the server'
    });
  }

  const { run_id, token } = issueRunToken();
  return res.status(201).json({ success: true, run_id, run_token: token });
});

// Save Score API
app.post('/scores', async (req, res) => {
  try {
    if (!GAME_RUN_SECRET || GAME_RUN_SECRET.length < 32) {
      return res.status(503).json({
        success: false,
        message: 'Game run verification is not configured on the server'
      });
    }

    const { player_name, score, survival_time, run_token } = req.body || {};

    if (
      typeof player_name !== 'string' ||
      player_name.trim().length === 0 ||
      player_name.trim().length > 30 ||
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
        message: 'Invalid or expired game run. Please start a new game.'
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

    const { data, error } = await supabase
      .from('scores')
      .insert([
        {
          player_name: player_name.trim(),
          score,
          survival_time,
          run_id: run.run_id
        }
      ])
      .select()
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

    res.status(201).json({
      success: true,
      message: 'Score saved successfully!',
      data
    });

  } catch (error) {
    console.error('Save Score Error:', error.message);

    res.status(500).json({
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
      .select('*')
      .order('score', { ascending: false })
      .limit(10);

    if (error) {
      throw error;
    }

    res.json({
      success: true,
      leaderboard: data
    });

  } catch (error) {
    console.error('Leaderboard Error:', error.message);

    res.status(500).json({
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
