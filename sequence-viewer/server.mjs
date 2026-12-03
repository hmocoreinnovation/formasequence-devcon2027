import http from 'node:http';
import {readFile} from 'node:fs/promises';
import {spawn} from 'node:child_process';
import {models, resolveModel, ViewerError} from './models.mjs';
import {getAccJson, viewerToken} from './dashboard.mjs';

const port = 4027;
const hosts = new Set(['localhost:' + port, '127.0.0.1:' + port]);
const assets = new Map([['/', ['index.html', 'text/html']], ['/viewer.js', ['viewer.js', 'text/javascript']], ['/sequence.js', ['sequence.js', 'text/javascript']], ['/style.css', ['style.css', 'text/css']]]);
const server = http.createServer(async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  const json = (code, data) => {
    res.writeHead(code, {'Content-Type': 'application/json'});
    res.end(JSON.stringify(data));
  };
  try {
    if (!hosts.has(req.headers.host)) return json(403, {error: 'Use the local viewer address.'});
    const route = new URL(req.url, 'http://localhost').pathname;
    if (route.startsWith('/api/')) {
      if (req.method !== 'POST' || req.headers.origin !== 'http://' + req.headers.host || req.headers['x-sequence-viewer'] !== '1') return json(403, {error: 'Open the viewer locally.'});
      if (route === '/api/models') return json(200, models.map(({id, label, acc}) => ({id, label, acc})));
      if (route === '/api/token') return json(200, await viewerToken());
      const source = models.find(model => route === '/api/models/' + model.id);
      if (source) return json(200, await resolveModel(source, getAccJson));
      return json(404, {error: 'Unknown model.'});
    }
    const asset = assets.get(route);
    if (!asset || req.method !== 'GET') return json(404, {error: 'Not found.'});
    const body = await readFile(new URL('./web/' + asset[0], import.meta.url));
    res.writeHead(200, {'Content-Type': asset[1] + '; charset=utf-8'});
    res.end(body);
  } catch (error) {
    return json(error instanceof ViewerError ? error.status : 503, {
      error: error instanceof ViewerError ? error.message : 'Cannot reach Dashboard or Autodesk. Check Dashboard, its PostgreSQL service, the linked Autodesk account, and network access, then retry.'
    });
  }
});

const address = 'http://127.0.0.1:' + port;
function openViewer(){
  if (process.platform !== 'win32' || !process.argv.includes('--open')) return;
  const openDefault = () => {
    const child = spawn('rundll32.exe', ['url.dll,FileProtocolHandler', address], {detached:true, stdio:'ignore', windowsHide:true});
    child.on('error',()=>console.log('Open ' + address + ' in your browser.')); child.unref();
  };
  const firefox = (process.env.ProgramFiles || 'C:/Program Files') + '/Mozilla Firefox/firefox.exe';
  const child=spawn(firefox, ['-new-window', address], {detached:true,stdio:'ignore',windowsHide:false});
  child.on('error',openDefault);child.unref();
}
server.on('error', async error => {
  if(error.code==='EADDRINUSE' && process.argv.includes('--open')){
    try{
      const response=await fetch(address,{signal:AbortSignal.timeout(3000)});
      if(response.ok && (await response.text()).includes('Federated construction sequence')){openViewer();return;}
    }catch{}
  }
  console.error('Viewer startup failed:',error.code);process.exitCode=1;
});
server.listen(port,'127.0.0.1',()=>{console.log('ACC Sequence Viewer  '+address);openViewer();});
