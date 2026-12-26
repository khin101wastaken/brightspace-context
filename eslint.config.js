import js from '@eslint/js';

// Begin with the shared retrieval contract. Expand this list as modules are updated.
export default [{
  files: ['extension/retrieval-protocol.js'],
  ...js.configs.recommended,
}];
