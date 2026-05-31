const express = require('express');
const session = require('express-session');
const path = require('path');
const { SESSION_SECRET } = require('./lib/auth');

const app = express();
const PORT = process.env.PORT || 8005;

app.use(express.json());

app.use(session({
  secret: SESSION_SECRET,
  resave: false,
  saveUninitialized: false,
  cookie: {
    secure: false,       // set true if behind HTTPS proxy
    httpOnly: true,
    maxAge: 8 * 60 * 60 * 1000,  // 8 hours
  },
  name: 'proxmount.sid',
}));

app.use('/auth', require('./routes/auth'));
app.use('/api', require('./routes/api'));
app.use(express.static(path.join(__dirname, 'public')));

app.get('*', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

app.listen(PORT, '0.0.0.0', () => {
  console.log(`\n  proxmount  →  http://localhost:${PORT}`);
  console.log(`  Run as root for full pct/mount access\n`);
});
