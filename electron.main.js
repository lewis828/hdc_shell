const { app, BrowserWindow, dialog } = require('electron');
const http = require('http');
const path = require('path');

const fixedPort = 9999;
const appUrl = `http://localhost:${fixedPort}`;
const windowIconPath = path.join(__dirname, 'assets', 'app-icon-final.png');

let mainWindow = null;

function StartBackendServer() {
  process.env.PORT = String(fixedPort);
  process.env.HDC_FIXED_PORT = '1';
  process.env.HDC_CONFIG_DIR = app.getPath('userData');
  process.env.HDC_BUNDLE_DIR = path.join(process.resourcesPath, 'hdc-bundle');
  require('./server.js');
}

function CheckServerOnce() {
  return new Promise((resolve) => {
    const req = http.get(`${appUrl}/api/ping`, (res) => {
      resolve(res.statusCode >= 200 && res.statusCode < 500);
      res.resume();
    });
    req.on('error', () => resolve(false));
    req.setTimeout(800, () => {
      req.destroy();
      resolve(false);
    });
  });
}

async function WaitServerReady(maxWaitMs = 15000, intervalMs = 250) {
  const start = Date.now();
  while (Date.now() - start < maxWaitMs) {
    const ok = await CheckServerOnce();
    if (ok) return true;
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
  return false;
}

function CreateMainWindow() {
  mainWindow = new BrowserWindow({
    width: 1360,
    height: 860,
    minWidth: 1100,
    minHeight: 700,
    autoHideMenuBar: true,
    title: 'HDC Shell Client',
    icon: windowIconPath,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false
    }
  });

  mainWindow.loadURL(appUrl);
}

async function BootstrapApp() {
  try {
    StartBackendServer();
    const isReady = await WaitServerReady();
    if (!isReady) {
      await dialog.showErrorBox('启动失败', `未能连接到 ${appUrl}，请检查端口是否被占用。`);
      app.quit();
      return;
    }
    CreateMainWindow();
  } catch (err) {
    dialog.showErrorBox('启动失败', err && err.message ? err.message : String(err));
    app.quit();
  }
}

app.whenReady().then(BootstrapApp);

app.on('window-all-closed', () => {
  app.quit();
});

