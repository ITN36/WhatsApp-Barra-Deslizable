import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const execFileAsync = promisify(execFile);

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const RESTART_EXIT_CODE = 75;

const DEFAULT_REPO_SLUG = 'ITN36/Whatsapp-Barra-Deslizable';
const UPDATE_BRANCH = process.env.UPDATE_BRANCH || 'main';
const TEMP_DIR = path.join(__dirname, '.update_tmp');

// Archivos y carpetas locales que NUNCA se sobrescriben al actualizar
const PROTECTED_ENTRIES = new Set([
  'auth_info_baileys',
  'session_cache.json',
  'session_cache.json.tmp',
  'media_cache',
  'runtime',
  'node_modules',
  '.git',
  '.env',
  '.update_tmp',
  '.shortcut_created',
]);

let updateInProgress = false;

function readLocalPackageJson() {
  const pkgPath = path.join(__dirname, 'package.json');
  return JSON.parse(readFileSync(pkgPath, 'utf8'));
}

function sanitizeReleaseNotes(notes) {
  if (!Array.isArray(notes)) {
    return [];
  }
  return notes
    .filter((item) => typeof item === 'string' && item.trim().length > 0)
    .map((item) => item.trim())
    .slice(0, 10);
}

export function getCurrentVersion() {
  try {
    return readLocalPackageJson().version || '1.0.0';
  } catch {
    return '1.0.0';
  }
}

export function getCurrentReleaseNotes() {
  try {
    return sanitizeReleaseNotes(readLocalPackageJson().releaseNotes);
  } catch {
    return [];
  }
}

export function getRepoSlug() {
  try {
    const repoUrl = readLocalPackageJson()?.repository?.url || '';
    const match = repoUrl.match(/github\.com[:/]([^/]+\/[^/.]+)(?:\.git)?$/i);
    if (match?.[1]) {
      return match[1];
    }
  } catch {
    // Usar slug por defecto
  }
  return DEFAULT_REPO_SLUG;
}

/**
 * Compara dos versiones semver (major.minor.patch).
 * Devuelve 1 si a > b, -1 si a < b, 0 si son iguales.
 */
export function compareVersions(a = '0.0.0', b = '0.0.0') {
  const parse = (ver) =>
    String(ver)
      .replace(/^v/i, '')
      .split('-')[0]
      .split('.')
      .map((part) => Number.parseInt(part, 10) || 0);

  const pa = parse(a);
  const pb = parse(b);
  const maxLen = Math.max(pa.length, pb.length, 3);

  for (let i = 0; i < maxLen; i += 1) {
    const na = pa[i] ?? 0;
    const nb = pb[i] ?? 0;
    if (na > nb) return 1;
    if (na < nb) return -1;
  }

  return 0;
}

export async function checkForUpdates() {
  const currentVersion = getCurrentVersion();
  const repoSlug = getRepoSlug();
  const rawPkgUrl = `https://raw.githubusercontent.com/${repoSlug}/${UPDATE_BRANCH}/package.json?t=${Date.now()}`;

  try {
    const response = await fetch(rawPkgUrl, {
      headers: {
        'Cache-Control': 'no-cache',
        'User-Agent': 'whatsapp-barra-deslizable-updater',
      },
      signal: AbortSignal.timeout(6000),
    });

    if (!response.ok) {
      return {
        currentVersion,
        latestVersion: currentVersion,
        updateAvailable: false,
        repoSlug,
        checkedAt: Date.now(),
        error: `HTTP ${response.status}`,
      };
    }

    const remotePkg = await response.json();
    const latestVersion = remotePkg?.version || currentVersion;
    const updateAvailable = compareVersions(latestVersion, currentVersion) > 0;
    const releaseNotes = sanitizeReleaseNotes(remotePkg?.releaseNotes);

    return {
      currentVersion,
      latestVersion,
      updateAvailable,
      releaseNotes,
      repoSlug,
      checkedAt: Date.now(),
    };
  } catch (error) {
    return {
      currentVersion,
      latestVersion: currentVersion,
      updateAvailable: false,
      releaseNotes: getCurrentReleaseNotes(),
      repoSlug,
      checkedAt: Date.now(),
      error: error.message,
    };
  }
}

async function extractZipWindows(zipPath, destDir) {
  const escapedZip = zipPath.replace(/'/g, "''");
  const escapedDest = destDir.replace(/'/g, "''");

  await execFileAsync(
    'powershell.exe',
    [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      `Expand-Archive -LiteralPath '${escapedZip}' -DestinationPath '${escapedDest}' -Force`,
    ],
    { timeout: 60000 }
  );
}

async function runNpmInstall() {
  const nodeDir = path.dirname(process.execPath);
  const npmCmd = path.join(nodeDir, 'npm.cmd');
  const command = existsSync(npmCmd) ? npmCmd : 'npm.cmd';

  await execFileAsync(
    'cmd.exe',
    ['/d', '/s', '/c', `"${command}" install --omit=dev --no-audit --no-fund`],
    {
      cwd: __dirname,
      env: {
        ...process.env,
        PATH: `${nodeDir};${process.env.PATH || ''}`,
      },
      timeout: 180000,
    }
  );
}

export async function applyUpdate(onProgress = () => {}) {
  if (updateInProgress) {
    return { ok: false, error: 'Ya hay una actualización en progreso.' };
  }

  updateInProgress = true;
  const previousVersion = getCurrentVersion();
  const repoSlug = getRepoSlug();
  const zipUrl = `https://github.com/${repoSlug}/archive/refs/heads/${UPDATE_BRANCH}.zip`;

  try {
    const oldDeps = JSON.stringify(readLocalPackageJson().dependencies || {});

    rmSync(TEMP_DIR, { recursive: true, force: true });
    mkdirSync(TEMP_DIR, { recursive: true });

    onProgress({
      stage: 'downloading',
      message: 'Descargando nueva versión desde GitHub...',
    });

    const response = await fetch(zipUrl, {
      redirect: 'follow',
      headers: {
        'User-Agent': 'whatsapp-barra-deslizable-updater',
      },
      signal: AbortSignal.timeout(45000),
    });

    if (!response.ok) {
      throw new Error(`No se pudo descargar el paquete (HTTP ${response.status}).`);
    }

    const zipBuffer = Buffer.from(await response.arrayBuffer());
    const zipPath = path.join(TEMP_DIR, 'update.zip');
    writeFileSync(zipPath, zipBuffer);

    onProgress({
      stage: 'extracting',
      message: 'Descomprimiendo actualización...',
    });

    const extractDir = path.join(TEMP_DIR, 'extracted');
    mkdirSync(extractDir, { recursive: true });
    await extractZipWindows(zipPath, extractDir);

    const extractedFolders = readdirSync(extractDir, { withFileTypes: true }).filter(
      (entry) => entry.isDirectory()
    );
    if (extractedFolders.length === 0) {
      throw new Error('El paquete descargado no contiene archivos válidos.');
    }

    const sourceRoot = path.join(extractDir, extractedFolders[0].name);
    const incomingPkgPath = path.join(sourceRoot, 'package.json');
    if (!existsSync(incomingPkgPath)) {
      throw new Error('Falta package.json en la versión descargada.');
    }

    const incomingPkg = JSON.parse(readFileSync(incomingPkgPath, 'utf8'));
    const newDeps = JSON.stringify(incomingPkg.dependencies || {});
    const updatedTo = incomingPkg.version || previousVersion;

    onProgress({
      stage: 'installing_files',
      message: `Aplicando archivos de la versión v${updatedTo}...`,
    });

    for (const entry of readdirSync(sourceRoot)) {
      if (PROTECTED_ENTRIES.has(entry)) {
        continue;
      }
      const srcPath = path.join(sourceRoot, entry);
      const destPath = path.join(__dirname, entry);
      cpSync(srcPath, destPath, { recursive: true, force: true });
    }

    const needsNpmInstall =
      oldDeps !== newDeps || !existsSync(path.join(__dirname, 'node_modules'));

    if (needsNpmInstall) {
      onProgress({
        stage: 'installing_deps',
        message: 'Actualizando dependencias de Node.js...',
      });
      await runNpmInstall();
    }

    rmSync(TEMP_DIR, { recursive: true, force: true });

    onProgress({
      stage: 'restarting',
      updatedTo,
      message: `Versión v${updatedTo} lista. Reiniciando aplicación...`,
    });

    return {
      ok: true,
      previousVersion,
      updatedTo,
      depsUpdated: needsNpmInstall,
    };
  } catch (error) {
    try {
      rmSync(TEMP_DIR, { recursive: true, force: true });
    } catch {
      // Ignorar errores de limpieza
    }

    onProgress({
      stage: 'error',
      error: error.message || 'No se pudo completar la actualización.',
    });

    return {
      ok: false,
      error: error.message || 'No se pudo completar la actualización.',
    };
  } finally {
    updateInProgress = false;
  }
}
