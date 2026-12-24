// Spheal desktop pet — Electron main process.
// Click-through and z-order:
// 1. Synchronous 8ms hit-zone unlock in main process using getContentBounds() (DPI-exact).
// 2. Paired with 1/255-alpha DOM #hitpad in renderer so Windows DirectComposition never drops clicks on WebGL.
// 3. Active z-order recovery (setAlwaysOnTop toggle + moveTop + restore) so Win+D / chat / topmost apps never bury Spheal.
const { app, BrowserWindow, ipcMain, screen, Menu, Tray, nativeImage, dialog } = require('electron');
const path = require('path');
const fs = require('fs');

const SNAPSHOT = process.argv.includes('--snapshot');
const ICON_PATH = path.join(__dirname, '..', 'assets', 'icon.png');

let win = null;
let tray = null;
let cursorTimer = null;
let topGuardTimer = null;

let petZone = { x: -9999, y: -9999, r: 0 };
let dragLocked = false;
let dragLockAt = 0;
let menuOpen = false;
let userHidden = false;
let ignoreState = null; // null forces initial sync

let settings = {
  scale: 'm',        // s | m | l (all scaled to ~80%)
  wander: true,
  look: true,
  appleChance: true, // probabilistic apple event
  sound: true,
  onTop: true,
  sleepAfter: 120,   // seconds of inactivity
};
const settingsFile = () => path.join(app.getPath('userData'), 'settings.json');

function loadSettings() {
  try { settings = { ...settings, ...JSON.parse(fs.readFileSync(settingsFile(), 'utf8')) }; } catch {}
}
function saveSettings() {
  try { fs.mkdirSync(path.dirname(settingsFile()), { recursive: true }); fs.writeFileSync(settingsFile(), JSON.stringify(settings, null, 2)); } catch {}
}
const sendCmd = (cmd, arg) => win && !win.isDestroyed() && win.webContents.send('cmd', { cmd, arg });
const pushSettings = () => win && !win.isDestroyed() && win.webContents.send('settings', settings);

function assertOnTop(rebind = false) {
  if (!win || win.isDestroyed() || userHidden) return;
  if (win.isMinimized()) win.restore();
  if (!win.isVisible()) win.showInactive();
  if (!settings.onTop) return;
  if (rebind) {
    // Force Electron on Windows to issue a fresh Win32 SetWindowPos(HWND_TOPMOST) even after Win+D (Show Desktop)!
    win.setAlwaysOnTop(false);
  }
  win.setAlwaysOnTop(true, 'screen-saver');
  win.moveTop();
}

function applyIgnore(wantIgnore, force = false) {
  if (!win || win.isDestroyed()) return;
  if (!force && wantIgnore === ignoreState) return;
  const entering = (ignoreState === true && wantIgnore === false);
  ignoreState = wantIgnore;
  win.setIgnoreMouseEvents(wantIgnore);
  // Right as cursor enters Spheal's outer halo (before user presses mouse button), ensure z-order is on top
  if (entering && settings.onTop && !dragLocked && !menuOpen) {
    win.moveTop();
  }
}

function syncMouseAt(cx, cy, force = false) {
  // Safety watchdog: never let a stale dragLock stick forever if OS swallowed mouseup (>15s without release)
  if (dragLocked && Date.now() - dragLockAt > 15000) dragLocked = false;
  const inside = petZone.r > 0 && Math.hypot(cx - petZone.x, cy - petZone.y) <= petZone.r;
  const interactive = dragLocked || (!menuOpen && inside);
  applyIgnore(!interactive, force);
}

function fitWindow() {
  if (!win || win.isDestroyed()) return;
  const d = screen.getPrimaryDisplay();
  win.setResizable(true);
  win.setBounds(d.workArea);
  win.setResizable(false);
  const cb = win.getContentBounds();
  win.webContents.send('bounds', { w: cb.width, h: cb.height });
}

function createWindow() {
  const d = screen.getPrimaryDisplay();
  win = new BrowserWindow({
    ...d.workArea,
    transparent: true,
    frame: false,
    thickFrame: false,
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    hasShadow: false,
    skipTaskbar: true,
    focusable: false,
    alwaysOnTop: settings.onTop,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      // Keep Chromium's normal hide/show lifecycle. On Windows, disabling it
      // can leave Chrome_RenderWidgetHostHWND hidden after showInactive():
      // the pet still renders and accepts right-clicks but loses left presses.
      backgroundThrottling: true,
    },
  });
  applyIgnore(true, true);
  if (settings.onTop) win.setAlwaysOnTop(true, 'screen-saver');
  win.webContents.on('console-message', (_e, ...a) => console.log('[renderer]', JSON.stringify(a)));
  win.loadFile(path.join(__dirname, 'index.html'), process.argv.includes('--pet-debug') ? { query: { debug: '1' } } : {});
  win.once('ready-to-show', () => {
    fitWindow();
    userHidden = false;
    assertOnTop(true);
    console.log('bounds', JSON.stringify(win.getContentBounds()), 'visible', win.isVisible());
  });
  win.on('minimize', () => {
    if (!userHidden) setTimeout(() => assertOnTop(true), 60);
  });
  win.webContents.on('did-finish-load', () => { pushSettings(); fitWindow(); });
  screen.on('display-metrics-changed', fitWindow);

  // High-frequency (8ms) synchronous hit-zone check + cursor forwarding using DPI-exact contentBounds.
  let lastKey = '';
  cursorTimer = setInterval(() => {
    if (!win || win.isDestroyed() || userHidden) return;
    const p = screen.getCursorScreenPoint();
    const b = win.getContentBounds();
    const cx = p.x - b.x;
    const cy = p.y - b.y;
    syncMouseAt(cx, cy);
    const key = `${cx},${cy}`;
    if (key !== lastKey) {
      lastKey = key;
      if (dragLocked) dragLockAt = Date.now(); // keep watchdog alive while actively moving
      win.webContents.send('cursor', { x: cx, y: cy });
    }
  }, 8);

  // Z-order guard: rescues Spheal even after Win+D (Show Desktop), chat windows, IME popups, or screenshots.
  // Never runs while dragLocked or menuOpen, so active dragging is never interrupted.
  topGuardTimer = setInterval(() => {
    if (!win || win.isDestroyed() || userHidden) return;
    if (settings.onTop && !dragLocked && !menuOpen) {
      assertOnTop(true);
    }
  }, 1500);
}

function buildMenu() {
  const set = (k, v) => () => {
    settings[k] = v; saveSettings(); pushSettings();
    if (k === 'onTop' && win) {
      if (v) assertOnTop(true);
      else win.setAlwaysOnTop(false);
    }
  };
  const toggle = (label, k) => ({ label, type: 'checkbox', checked: !!settings[k], click: (mi) => set(k, mi.checked)() });
  const size = (label, v) => ({ label, type: 'radio', checked: settings.scale === v, click: set('scale', v) });
  return Menu.buildFromTemplate([
    { label: '拍拍手 👏', click: () => sendCmd('clap') },
    { label: '滚滚滚 🔵', click: () => sendCmd('roll') },
    { label: '打瞌睡 🥱', click: () => sendCmd('doze') },
    { label: '睡觉 💤', submenu: [
      { label: '仰天大睡（肚皮朝上）', click: () => sendCmd('sleepBelly') },
      { label: '侧躺打呼睡', click: () => sendCmd('sleepSide') },
      { label: '随机睡姿 / 叫醒', click: () => sendCmd('toggleSleep') },
    ]},
    { label: '空翻 🌀', click: () => sendCmd('flip') },
    { label: '顶苹果 / 拿走苹果 🍎', click: () => sendCmd('apple') },
    { label: '叫一声 ♪', click: () => sendCmd('squeak') },
    { type: 'separator' },
    toggle('自由活动', 'wander'),
    toggle('随机顶苹果', 'appleChance'),
    toggle('眼睛跟随鼠标', 'look'),
    toggle('音效', 'sound'),
    toggle('窗口置顶', 'onTop'),
    { label: '大小', submenu: [size('小', 's'), size('中（默认）', 'm'), size('大', 'l')] },
    { type: 'separator' },
    { label: '隐藏 / 显示', click: toggleVisible },
    { label: '关于与同人声明', click: () => dialog.showMessageBox({
      type: 'info',
      title: '海豹球桌宠',
      message: '海豹球桌宠  v' + app.getVersion() + '  ·  非官方同人作品',
      detail: [
        '由宝可梦爱好者 nossenrick 制作，免费分享，禁止商用、倒卖或付费分发。',
        '宝可梦及海豹球的角色形象、名称与商标归原权利人所有。本项目未经官方授权或认可。',
        '© Pokémon/Nintendo/Creatures/GAME FREAK',
        'https://github.com/nossenrick/SphealPet'
      ].join('\n\n'),
      buttons: ['知道了']
    }) },
    { label: '退出', click: () => app.quit() },
  ]);
}
function toggleVisible() {
  if (!win || win.isDestroyed()) return;
  if (!userHidden && win.isVisible()) {
    userHidden = true;
    win.hide();
  } else {
    userHidden = false;
    assertOnTop(true);
  }
}

function createTray() {
  if (!fs.existsSync(ICON_PATH)) return;
  const img = nativeImage.createFromBuffer(fs.readFileSync(ICON_PATH));
  tray = new Tray(img);
  tray.setToolTip('Spheal Desktop Pet 海豹球');
  tray.on('click', toggleVisible);
  tray.on('right-click', () => tray.popUpContextMenu(buildMenu()));
}

ipcMain.handle('get-init', () => {
  const cb = (win && !win.isDestroyed()) ? win.getContentBounds() : screen.getPrimaryDisplay().workArea;
  return { settings, bounds: { w: cb.width, h: cb.height } };
});
ipcMain.on('pet-zone', (_e, z) => {
  if (!z) return;
  petZone = z;
  if (win && !win.isDestroyed() && !userHidden) {
    const p = screen.getCursorScreenPoint();
    const b = win.getContentBounds();
    syncMouseAt(p.x - b.x, p.y - b.y);
  }
});
ipcMain.on('drag-lock', (_e, v) => {
  dragLocked = !!v;
  dragLockAt = dragLocked ? Date.now() : 0;
  if (dragLocked) applyIgnore(false, true);
  else if (win && !win.isDestroyed()) {
    const p = screen.getCursorScreenPoint();
    const b = win.getContentBounds();
    syncMouseAt(p.x - b.x, p.y - b.y, true);
  }
});
ipcMain.on('show-menu', () => {
  if (!win || win.isDestroyed()) return;
  menuOpen = true;
  dragLocked = false;
  const menu = buildMenu();
  const onDone = () => {
    if (!menuOpen) return;
    menuOpen = false;
    dragLocked = false;
    if (!win || win.isDestroyed()) return;
    assertOnTop(true);
    const p = screen.getCursorScreenPoint();
    const b = win.getContentBounds();
    syncMouseAt(p.x - b.x, p.y - b.y, true);
    win.webContents.send('menu-closed');
  };
  menu.once('menu-will-close', () => setTimeout(onDone, 20));
  menu.popup({ window: win, callback: onDone });
});
ipcMain.on('quit', () => app.quit());
ipcMain.handle('read-model', () => {
  const b = fs.readFileSync(path.join(__dirname, '..', 'model', 'spheal.glb'));
  return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength);
});
ipcMain.handle('read-ice', () => {
  const b = fs.readFileSync(path.join(__dirname, '..', 'model', 'ice_floe.glb'));
  return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength);
});
ipcMain.handle('read-cries', () => {
  const dir = path.join(__dirname, '..', 'assets');
  return ['cry1.wav', 'cry2.wav'].map((name) => {
    const p = path.join(dir, name);
    if (!fs.existsSync(p)) return null;
    const b = fs.readFileSync(p);
    return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength);
  }).filter(Boolean);
});
ipcMain.on('save-png', (_e, name, dataUrl) => {
  const dir = path.join(__dirname, '..', 'snapshots');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, name), Buffer.from(dataUrl.split(',')[1], 'base64'));
});
ipcMain.on('snap-done', () => app.quit());

const gotLock = SNAPSHOT || app.requestSingleInstanceLock();
if (!gotLock) app.quit();
app.on('second-instance', () => { userHidden = false; assertOnTop(true); });

app.whenReady().then(() => {
  if (!['model/spheal.glb', 'model/ice_floe.glb', 'assets/icon.png'].every(
    file => fs.existsSync(path.join(__dirname, '..', file)))) {
    dialog.showErrorBox('缺少桌宠资源', '源码未附带模型和图标。请从 GitHub Releases 下载完整的 Windows 版。');
    app.quit();
    return;
  }
  loadSettings();
  if (SNAPSHOT) {
    win = new BrowserWindow({
      width: 600, height: 600, show: true, transparent: true, frame: false,
      webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: false, backgroundThrottling: false },
    });
    win.webContents.on('console-message', (_e, ...a) => console.log('[renderer]', JSON.stringify(a)));
    win.webContents.on('render-process-gone', (_e, d) => console.log('[gone]', JSON.stringify(d)));
    win.loadFile(path.join(__dirname, 'index.html'), { query: { snapshot: '1' } });
    return;
  }
  createWindow();
  createTray();
});
app.on('window-all-closed', () => app.quit());
app.on('before-quit', () => { clearInterval(cursorTimer); clearInterval(topGuardTimer); saveSettings(); });
