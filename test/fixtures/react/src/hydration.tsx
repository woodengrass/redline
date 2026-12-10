import { hydrateRoot } from 'react-dom/client';

hydrateRoot(document.getElementById('root')!, <h1>Server-rendered heading</h1>, {
  onRecoverableError: error => { throw error; },
});
