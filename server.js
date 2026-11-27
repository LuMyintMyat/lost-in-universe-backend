
require('dotenv').config();

const express = require('express');
const cors = require('cors');
const { createClient } = require('@supabase/supabase-js');

const app = express();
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

app.use(express.json());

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

// Start Server
app.listen(PORT, () => {
  console.log(
    `Space Dodge Backend listening on port ${PORT}`
  );
});
