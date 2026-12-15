const fs = require('fs');
const path = require('path');

// Couverture de l'adaptateur seul : tout ce qui est dans contracts/ est ignoré, sauf adapters.
const skipFiles = fs.readdirSync(path.join(__dirname, 'contracts')).filter((entry) => entry !== 'adapters');

module.exports = {
  skipFiles,
  istanbulReporter: ['text', 'json'],
};
