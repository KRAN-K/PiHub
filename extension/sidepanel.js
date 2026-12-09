import { getServer } from './shared.js';
const server = await getServer();
if (server) { const f = document.getElementById('f'); f.src = server; f.hidden = false; }
else document.getElementById('msg').hidden = false;
