const Module = require('node:module');
const path = require('node:path');

// Render installs this monorepo's backend dependencies under apps/backend/node_modules,
// while some shared workspace packages are hoisted to the repository root. Add the
// backend-local node_modules directory to Node's global lookup paths before Nest starts.
const backendNodeModules = path.resolve(__dirname, '..', 'node_modules');
process.env.NODE_PATH = [backendNodeModules, process.env.NODE_PATH]
  .filter(Boolean)
  .join(path.delimiter);
Module._initPaths();

require(path.resolve(__dirname, '..', 'dist', 'main.js'));
