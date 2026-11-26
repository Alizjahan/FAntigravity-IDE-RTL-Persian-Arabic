import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import {
    PATCH_MARKER_START,
    PATCH_MARKER_END,
    CSS_FILENAME,
    JS_FILENAME,
    STATE_FILENAME,
    BRIDGE_PORT
} from './constants.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
import { generateChatStyles } from './style-generator.js';
import { generateRuntimeJs } from './runtime-generator.js';

const WORKBENCH_DIR_CANDIDATES = [
    ['out', 'vs', 'code', 'electron-sandbox', 'workbench'],
    ['out', 'vs', 'code', 'electron-browser', 'workbench'],
    ['out', 'vs', 'workbench']
];

const HTML_PATTERN = /^workbench(?:-[\w-]+)?\.html$/i;
const PATCH_REGEX = new RegExp(`\\r?\\n?[ \\t]*${escapeRegExp(PATCH_MARKER_START)}[\\s\\S]*?${escapeRegExp(PATCH_MARKER_END)}[ \\t]*\\r?\\n?`, 'g');
const MAIN_PATCH_START = '/* FANTIGRAVITY-IDE-RTL-START */';
const MAIN_PATCH_END = '/* FANTIGRAVITY-IDE-RTL-END */';
const MAIN_PATCH_REGEX = /\r?\n?\/\* FANTIGRAVITY-IDE-RTL-START \*\/[\s\S]*?\/\* FANTIGRAVITY-IDE-RTL-END \*\/\r?\n?/g;

function escapeRegExp(string) {
    return string.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Discover all workbench HTML documents in Antigravity IDE / VS Code
 */
export function findWorkbenchTargets(appRoot) {
    if (!appRoot || typeof appRoot !== 'string' || !fs.existsSync(appRoot)) {
        return [];
    }

    const outDir = path.join(appRoot, 'out');
    const targets = [];

    for (const segments of WORKBENCH_DIR_CANDIDATES) {
        const dir = path.join(appRoot, ...segments);
        if (!fs.existsSync(dir)) continue;

        try {
            const entries = fs.readdirSync(dir);
            for (const name of entries) {
                if (!HTML_PATTERN.test(name) || /-dev\.html$/i.test(name)) continue;
                const htmlPath = path.join(dir, name);
                targets.push({
                    name,
                    htmlPath,
                    dir,
                    checksumKey: path.relative(outDir, htmlPath).split(path.sep).join('/')
                });
            }
        } catch (_) {}
    }

    // Sort to keep main workbench first
    targets.sort((a, b) => {
        if (a.name === 'workbench.html') return -1;
        if (b.name === 'workbench.html') return 1;
        return a.name.localeCompare(b.name);
    });

    return targets;
}

function getMainJsPath(appRoot) {
    if (!appRoot || typeof appRoot !== 'string') return null;
    const p = path.join(appRoot, 'out', 'main.js');
    return fs.existsSync(p) ? p : null;
}

/**
 * Check if FAntigravity patch is applied
 */
export function isPatchApplied(appRoot) {
    const targets = findWorkbenchTargets(appRoot);
    if (targets.length === 0) return false;

    let htmlPatched = false;
    for (const target of targets) {
        try {
            const content = fs.readFileSync(target.htmlPath, 'utf8');
            if (content.includes(PATCH_MARKER_START)) {
                htmlPatched = true;
                break;
            }
        } catch (_) {}
    }
    if (!htmlPatched) return false;

    const mainJsPath = getMainJsPath(appRoot);
    if (mainJsPath) {
        try {
            const mainContent = fs.readFileSync(mainJsPath, 'utf8');
            if (!mainContent.includes(MAIN_PATCH_START)) return false;
        } catch (_) {}
    }

    return true;
}

/**
 * Remove checksums from product.json so IDE never reports installation corruption
 */
function stripChecksums(appRoot, checksumKeys) {
    try {
        const productPath = path.join(appRoot, 'product.json');
        if (!fs.existsSync(productPath)) return;

        const content = fs.readFileSync(productPath, 'utf8');
        const product = JSON.parse(content);
        if (!product.checksums) return;

        const backupPath = `${productPath}.bak`;
        if (!fs.existsSync(backupPath)) {
            fs.copyFileSync(productPath, backupPath);
        }

        let changed = false;
        for (const key of checksumKeys) {
            if (product.checksums[key] !== undefined) {
                delete product.checksums[key];
                changed = true;
            }
        }

        if (changed) {
            fs.writeFileSync(productPath, JSON.stringify(product, null, '\t'), 'utf8');
        }
    } catch (_) {}
}

/**
 * Restore product.json checksums from backup
 */
function restoreChecksums(appRoot, checksumKeys) {
    try {
        const productPath = path.join(appRoot, 'product.json');
        const backupPath = `${productPath}.bak`;
        if (!fs.existsSync(backupPath)) return;

        const backup = JSON.parse(fs.readFileSync(backupPath, 'utf8'));
        const current = JSON.parse(fs.readFileSync(productPath, 'utf8'));

        if (backup.checksums && current.checksums) {
            for (const key of checksumKeys) {
                if (backup.checksums[key] !== undefined) {
                    current.checksums[key] = backup.checksums[key];
                }
            }
            fs.writeFileSync(productPath, JSON.stringify(current, null, '\t'), 'utf8');
        }
    } catch (_) {}
}

/**
 * Inject FAntigravity IDE RTL into all workbench documents
 */
export function injectChatStyles(appRoot, config) {
    const targets = findWorkbenchTargets(appRoot);
    if (targets.length === 0) {
        return {
            success: false,
            modifiedCount: 0,
            error: 'Could not find any workbench HTML documents.'
        };
    }

    const cssContent = generateChatStyles(config);
    const jsContent = generateRuntimeJs(config);
    const stateContent = JSON.stringify(config, null, 2);

    const assetDirs = new Set(targets.map(t => t.dir));
    for (const dir of assetDirs) {
        try {
            fs.writeFileSync(path.join(dir, CSS_FILENAME), cssContent, 'utf8');
            fs.writeFileSync(path.join(dir, JS_FILENAME), jsContent, 'utf8');
            fs.writeFileSync(path.join(dir, STATE_FILENAME), stateContent, 'utf8');

            const fontsSrcDir = path.join(__dirname, '..', 'assets', 'fonts');
            const vazirSrc = path.join(fontsSrcDir, 'Vazirmatn-Variable.woff2');
            const dubaiSrc = path.join(fontsSrcDir, 'Dubai-Regular.ttf');
            const snappSrc = path.join(fontsSrcDir, 'SnappWeb2.0-Regular.woff');
            if (fs.existsSync(vazirSrc)) {
                fs.copyFileSync(vazirSrc, path.join(dir, 'Vazirmatn-Variable.woff2'));
            }
            if (fs.existsSync(dubaiSrc)) {
                fs.copyFileSync(dubaiSrc, path.join(dir, 'Dubai-Regular.ttf'));
            }
            if (fs.existsSync(snappSrc)) {
                fs.copyFileSync(snappSrc, path.join(dir, 'SnappWeb2.0-Regular.woff'));
            }
        } catch (err) {
            return {
                success: false,
                modifiedCount: 0,
                error: `Failed to write assets in ${dir}: ${err.message}`
            };
        }
    }

    let modifiedCount = 0;
    const patchedKeys = [];

    for (const target of targets) {
        try {
            let html = fs.readFileSync(target.htmlPath, 'utf8');

            // Strip existing patch
            html = html.replace(PATCH_REGEX, '');

            // Ensure backup exists
            const backupPath = `${target.htmlPath}.bak`;
            if (!fs.existsSync(backupPath)) {
                fs.copyFileSync(target.htmlPath, backupPath);
            }

            const injection = `\n\t${PATCH_MARKER_START}\n\t<link rel="stylesheet" href="./${CSS_FILENAME}">\n\t<script src="./${JS_FILENAME}"></script>\n\t${PATCH_MARKER_END}\n`;

            const headClose = html.indexOf('</head>');
            if (headClose !== -1) {
                html = html.substring(0, headClose) + injection + html.substring(headClose);
            } else {
                const htmlClose = html.lastIndexOf('</html>');
                html = htmlClose !== -1
                    ? html.substring(0, htmlClose) + injection + html.substring(htmlClose)
                    : html + injection;
            }

            fs.writeFileSync(target.htmlPath, html, 'utf8');
            patchedKeys.push(target.checksumKey);
            modifiedCount++;
        } catch (err) {
            return {
                success: false,
                modifiedCount,
                error: `Failed to patch ${target.name}: ${err.message}`
            };
        }
    }

    // Patch out/main.js for Electron iframe/webview injection (Antigravity IDE 1.107+)
    const mainJsPath = getMainJsPath(appRoot);
    if (mainJsPath) {
        try {
            let mainCode = fs.readFileSync(mainJsPath, 'utf8');
            mainCode = mainCode.replace(MAIN_PATCH_REGEX, '');

            const mainBackupPath = `${mainJsPath}.bak`;
            if (!fs.existsSync(mainBackupPath)) {
                fs.copyFileSync(mainJsPath, mainBackupPath);
            }

            const mainHook = `\n${MAIN_PATCH_START}
(async () => {
  try {
    const __fgElectron = await import('electron');
    const app = __fgElectron.app || (__fgElectron.default && __fgElectron.default.app);
    const webContents = __fgElectron.webContents || (__fgElectron.default && __fgElectron.default.webContents);
    const webFrameMain = __fgElectron.webFrameMain || (__fgElectron.default && __fgElectron.default.webFrameMain);
    const __fgFs = await import('fs');
    const __fgPath = await import('path');
    const __fgUrl = await import('url');

    const __fgOutDir = __fgPath.dirname(__fgUrl.fileURLToPath(import.meta.url));
    const __fgWbDir = __fgPath.join(__fgOutDir, 'vs', 'code', 'electron-browser', 'workbench');
    const __fgCssPath = __fgPath.join(__fgWbDir, '${CSS_FILENAME}');
    const __fgJsPath = __fgPath.join(__fgWbDir, '${JS_FILENAME}');
    const __fgStatePath = __fgPath.join(__fgWbDir, '${STATE_FILENAME}');
    const __fgBridge = 'http://127.0.0.1:${BRIDGE_PORT}';

    const __fgInjectFrame = (frame) => {
      try {
        if (!frame || frame.isDestroyed()) return;
        const u = frame.url || '';
        if (!/^https?:\\/\\/(?:127\\.0\\.0\\.1|localhost):\\d+/i.test(u)) return;
        if (!__fgFs.existsSync(__fgStatePath)) return;
        const state = JSON.parse(__fgFs.readFileSync(__fgStatePath, 'utf8'));
        if (state.enabled === false) return;
        const cssRaw = __fgFs.existsSync(__fgCssPath) ? __fgFs.readFileSync(__fgCssPath, 'utf8') : '';
        const jsRaw = __fgFs.existsSync(__fgJsPath) ? __fgFs.readFileSync(__fgJsPath, 'utf8') : '';
        const css = cssRaw
          .replace(/url\\(['"]?\\.\\/Vazirmatn-Variable\\.woff2['"]?\\)/g, "url('" + __fgBridge + "/Vazirmatn-Variable.woff2')")
          .replace(/url\\(['"]?\\.\\/Dubai-Regular\\.ttf['"]?\\)/g, "url('" + __fgBridge + "/Dubai-Regular.ttf')")
          .replace(/url\\(['"]?\\.\\/SnappWeb2\\.0-Regular\\.woff['"]?\\)/g, "url('" + __fgBridge + "/SnappWeb2.0-Regular.woff')");
        const js = jsRaw
          .replace(/url\\(['"]?\\.\\/Vazirmatn-Variable\\.woff2['"]?\\)/g, "url('" + __fgBridge + "/Vazirmatn-Variable.woff2')")
          .replace(/url\\(['"]?\\.\\/Dubai-Regular\\.ttf['"]?\\)/g, "url('" + __fgBridge + "/Dubai-Regular.ttf')")
          .replace(/url\\(['"]?\\.\\/SnappWeb2\\.0-Regular\\.woff['"]?\\)/g, "url('" + __fgBridge + "/SnappWeb2.0-Regular.woff')");
        const boot = '(() => { if (window.__FANTIGRAVITY_IDE_LOADED__) return; window.__FANTIGRAVITY_IDE_LOADED__ = true; try { var s = document.getElementById("fantigravity-base-css"); if (!s) { s = document.createElement("style"); s.id = "fantigravity-base-css"; (document.head || document.documentElement).appendChild(s); } s.textContent = ' + JSON.stringify(css) + '; } catch (_) {} try { ' + js + ' } catch (e) { console.error("FAntigravity IDE iframe error:", e); } })();';
        frame.executeJavaScript(boot).catch(() => {});
      } catch (_) {}
    };

    const __fgScanWc = (wc) => {
      try {
        if (!wc || wc.isDestroyed()) return;
        if (wc.mainFrame && wc.mainFrame.framesInSubtree) {
          for (const f of wc.mainFrame.framesInSubtree) __fgInjectFrame(f);
        }
      } catch (_) {}
    };

    const __fgHookWc = (wc) => {
      try {
        if (!wc || wc.isDestroyed() || wc.__fgHooked) return;
        wc.__fgHooked = true;
        wc.on('did-frame-finish-load', (_e, _isMain, procId, routId) => {
          try {
            if (webFrameMain && procId !== undefined && routId !== undefined) {
              const frame = webFrameMain.fromId(procId, routId);
              if (frame) __fgInjectFrame(frame);
            }
          } catch (_) {}
          __fgScanWc(wc);
        });
        wc.on('did-finish-load', () => __fgScanWc(wc));
        wc.on('dom-ready', () => __fgScanWc(wc));
        __fgScanWc(wc);
      } catch (_) {}
    };

    if (app) {
      app.on('web-contents-created', (_ev, wc) => __fgHookWc(wc));
    }
    if (webContents && typeof webContents.getAllWebContents === 'function') {
      for (const wc of webContents.getAllWebContents()) __fgHookWc(wc);
    }
  } catch (_) {}
})();
${MAIN_PATCH_END}\n`;

            fs.writeFileSync(mainJsPath, mainCode.trimEnd() + mainHook, 'utf8');
            patchedKeys.push('main.js');
        } catch (_) {}
    }

    // Strip checksums to guarantee 0 corrupt alerts
    stripChecksums(appRoot, patchedKeys);

    return {
        success: true,
        modifiedCount
    };
}

/**
 * Remove FAntigravity IDE RTL cleanly and restore all original files
 */
export function removeChatStyles(appRoot) {
    const targets = findWorkbenchTargets(appRoot);
    let removedCount = 0;
    const restoredKeys = [];

    for (const target of targets) {
        try {
            if (!fs.existsSync(target.htmlPath)) continue;
            let html = fs.readFileSync(target.htmlPath, 'utf8');

            if (html.includes(PATCH_MARKER_START)) {
                html = html.replace(PATCH_REGEX, '');
                fs.writeFileSync(target.htmlPath, html, 'utf8');
                restoredKeys.push(target.checksumKey);
                removedCount++;
            }

            // Restore from backup if exists
            const backupPath = `${target.htmlPath}.bak`;
            if (fs.existsSync(backupPath)) {
                fs.copyFileSync(backupPath, target.htmlPath);
                fs.unlinkSync(backupPath);
            }
        } catch (_) {}
    }

    // Clean assets
    const assetDirs = new Set(targets.map(t => t.dir));
    for (const dir of assetDirs) {
        for (const file of [CSS_FILENAME, JS_FILENAME, STATE_FILENAME, 'Vazirmatn-Variable.woff2', 'Dubai-Regular.ttf', 'SnappWeb2.0-Regular.woff']) {
            const p = path.join(dir, file);
            if (fs.existsSync(p)) {
                try { fs.unlinkSync(p); } catch (_) {}
            }
        }
    }

    const mainJsPath = getMainJsPath(appRoot);
    if (mainJsPath) {
        try {
            const mainBackupPath = `${mainJsPath}.bak`;
            if (fs.existsSync(mainBackupPath)) {
                fs.copyFileSync(mainBackupPath, mainJsPath);
                fs.unlinkSync(mainBackupPath);
            } else {
                let mainCode = fs.readFileSync(mainJsPath, 'utf8');
                if (mainCode.includes(MAIN_PATCH_START)) {
                    mainCode = mainCode.replace(MAIN_PATCH_REGEX, '');
                    fs.writeFileSync(mainJsPath, mainCode, 'utf8');
                }
            }
            restoredKeys.push('main.js');
        } catch (_) {}
    }

    restoreChecksums(appRoot, restoredKeys);

    return {
        success: true,
        removedCount
    };
}
