// Starts the HTTP server
require('dotenv').config();
const { createApp } = require('./app');

if (!process.env.JWT_SECRET || !process.env.DATABASE_URL) {
  console.error('Missing JWT_SECRET or DATABASE_URL in environment');
  process.exit(1);
}

const port = process.env.PORT || 3000;
createApp().listen(port, () => {
  console.log(`Server running on http://localhost:${port}`);
});