import express from 'express';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const PORT = Number(process.env.PORT) || 3000;
const HOST = '0.0.0.0';

const staticDirs = ['css', 'data', 'images', 'js', 'legend', 'webfonts'];
for (const dir of staticDirs) {
  app.use(`/${dir}`, express.static(path.join(__dirname, dir)));
}
app.use('/assets', express.static(path.join(__dirname, 'public', 'assets')));

app.get('/Logo%20Mojokerto.png', (_req, res) => {
  res.sendFile(path.join(__dirname, 'Logo Mojokerto.png'));
});

app.get('/gambartpa', (_req, res) => {
  res.type('image/jpeg').sendFile(path.join(__dirname, 'gambartpa'));
});

app.get('/TPAA', (_req, res) => {
  res.type('image/jpeg').sendFile(path.join(__dirname, 'TPAA'));
});

app.get(['/', '/index.html'], (_req, res) => {
  res.sendFile(path.join(__dirname, 'index.html'));
});

app.get('*', (_req, res) => {
  res.sendFile(path.join(__dirname, 'index.html'));
});

app.listen(PORT, HOST, () => {
  console.log(`Server listening on http://${HOST}:${PORT}`);
});
