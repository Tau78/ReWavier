import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

const engine = readFileSync(join(root, 'src/audio/fileEngine.ts'), 'utf8');
assert.match(engine, /shouldPlayInBackground:\s*true/);
assert.match(engine, /keepAudioSessionActive:\s*true/);
assert.match(engine, /setActiveForLockScreen\(\s*true/);
assert.doesNotMatch(engine, /shouldPlayInBackground:\s*false/);
assert.match(engine, /player\.clearLockScreenControls\(\)/);
const publishBody = engine.match(/private publishLockScreen\(\) \{[\s\S]*?\n  \}/)?.[0] ?? '';
assert.match(publishBody, /setActiveForLockScreen/);
assert.doesNotMatch(publishBody, /clearLockScreenControls/);

const app = JSON.parse(readFileSync(join(root, 'app.json'), 'utf8'));
assert.ok(app.expo.ios.infoPlist.UIBackgroundModes.includes('audio'));
assert.ok(
  app.expo.android.permissions.includes('android.permission.FOREGROUND_SERVICE_MEDIA_PLAYBACK'),
);

const cassette = readFileSync(join(root, 'src/features/player/CassetteDeck.tsx'), 'utf8');
const reelSpin = cassette.match(/function useReelSpin[\s\S]*?\n  \}, \[spinL, spinR\]\);/)?.[0] ?? '';
assert.ok(reelSpin.length > 0, 'useReelSpin hook not found');
assert.match(reelSpin, /AppState\.addEventListener\('change'/);
assert.match(reelSpin, /AppState\.currentState !== 'active'/);
assert.match(reelSpin, /if \(playingRef\.current \|\| coast\.current > 0\) \{\s*frame = requestAnimationFrame\(tick\);/s);
// Old bug: rAF always rescheduled after setValue, even when idle/background.
assert.doesNotMatch(
  reelSpin,
  /spinL\.setValue\([^)]+\);\s*spinR\.setValue\([^)]+\);\s*frame = requestAnimationFrame\(tick\);/s,
);
assert.match(cassette, /function GlassSheen[\s\S]*onAppUiActiveChange/);
assert.match(cassette, /const animate = playing && uiActive/);

const playerStore = readFileSync(join(root, 'src/store/playerStore.ts'), 'utf8');
assert.match(playerStore, /function publishPlaybackUi/);
assert.match(playerStore, /isAppUiActive\(\)/);
assert.match(
  playerStore,
  /AppState\.addEventListener\('change', \(next\) => \{[\s\S]*next !== 'active'/,
);
const onEngineFrame =
  playerStore.match(/function onEngineFrame\(positionMs: number, playing: boolean\) \{[\s\S]*?\n\}/)?.[0] ??
  '';
assert.ok(onEngineFrame.length > 0, 'onEngineFrame not found');
assert.match(onEngineFrame, /publishPlaybackUi\(positionMs, playing\);/);
assert.doesNotMatch(
  onEngineFrame,
  /usePlayerStore\.setState\(\{ positionMs, isPlaying: playing \}\);/,
);

const waveform = readFileSync(join(root, 'src/features/player/Waveform.tsx'), 'utf8');
assert.match(waveform, /isAppUiActive\(\)/);
assert.match(waveform, /stopPlayheadAnim\(\);\s*return;/);

const appUi = readFileSync(join(root, 'src/app/appUiActive.ts'), 'utf8');
assert.match(appUi, /export function isAppUiActive/);
assert.match(appUi, /export function onAppUiActiveChange/);

const sketch = readFileSync(join(root, 'src/features/library/RecordSketchScreen.tsx'), 'utf8');
assert.match(sketch, /applyPlaybackAudioMode/);
assert.match(sketch, /shouldPlayInBackground:\s*false/);

const auth = readFileSync(join(root, 'src/app/AuthenticatedApp.tsx'), 'utf8');
assert.match(auth, /<WaveformDecoderHost/);
assert.match(auth, /<ClipExtractorHost/);
assert.doesNotMatch(auth, /mediaHostsShouldMount/);
assert.doesNotMatch(auth, /mediaHostsActive/);

const appTsx = readFileSync(join(root, 'App.tsx'), 'utf8');
assert.match(appTsx, /state === 'background'/);
assert.doesNotMatch(appTsx, /state === 'inactive'/);

console.log('check-background-playback: ok');
