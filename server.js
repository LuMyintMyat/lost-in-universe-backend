
require('dotenv').config();

const express = require('express');
const cors = require('cors');
const { rateLimit } = require('express-rate-limit');
const { createClient } = require('@supabase/supabase-js');

const app = express();
// Render forwards client IPs through its proxy. Keep this hop count aligned
// with the actual Render proxy chain; do not set trust proxy to `true`.
app.set('trust proxy', 1);
const PORT = Number(process.env.PORT) || 3000;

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
    // Allow non-browser clients and configured frontend origins.
    if (!origin || allowedOrigins.includes(origin.replace(/\/$/, ''))) {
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

// Apply this before JSON parsing so even malformed POST requests count.
app.use('/scores', (req, res, next) => {
  if (req.method !== 'POST') return next();
  return scoreSubmissionLimiter(req, res, next);
});

app.use(express.json({ limit: '10kb' }));

// Home API
app.get('/', (req, res) => {
  res.json({
    message: 'Space Dodge Backend is running!'
  });
});

// Save Score API
app.post('/scores', async (req, res) => {
  try {
    const { player_name, score, survival_time } = req.body;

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

    const { data, error } = await supabase
      .from('scores')
      .insert([
        {
          player_name: player_name.trim(),
          score,
          survival_time
        }
      ])
      .select()
      .single();

    if (error) {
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
