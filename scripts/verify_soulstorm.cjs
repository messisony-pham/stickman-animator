'use strict';
// Content checks: every rule below is asserted against the shipped HTML itself, so the
// two published files can never drift from what was verified.
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.join(__dirname, '..');

// A Windows checkout hands back CRLF, so every regex below that spans two lines
// (`});\n`) would silently miss. Normalise once, at the read, so the same suite
// verifies the same text on every machine.
const fsRawRead = fs.readFileSync;
fs.readFileSync = function () {
  const out = fsRawRead.apply(fs, arguments);
  return typeof out === 'string' ? out.replace(/\r\n/g, '\n') : out;
};

// --------------------------------------------------------------------- lint
// Finds names used before their own `const`/`let` declaration inside a function.
// This is the bug class that froze the taoist fight: drawStickman's draw blocks
// reference shared locals (`armY`) that are declared further down the function,
// which is a ReferenceError at run time but perfectly valid-looking source.
function stripSourceNoise(s) {
  // Blank out comments and string literals *in place* (same length, newlines kept)
  // so the offset math still lines up and prose like "the shared armY const" is
  // not mistaken for code.
  const blank = (m) => m.replace(/[^\n]/g, ' ');
  return s
    .replace(/\/\*[\s\S]*?\*\//g, blank)
    .replace(/\/\/[^\n]*/g, blank)
    .replace(/'(?:[^'\\\n]|\\.)*'|"(?:[^"\\\n]|\\.)*"|`(?:[^`\\]|\\.)*`/g, blank);
}
function tdzOffenders(html) {
  const start = html.indexOf('function drawStickman');
  let from = start, body = html;
  if (start >= 0) {
    let depth = 0, end = html.length;
    for (let i = html.indexOf('{', start); i < html.length; i++) {
      if (html[i] === '{') depth++;
      else if (html[i] === '}') { depth--; if (!depth) { end = i + 1; break; } }
    }
    body = stripSourceNoise(html.slice(start, end));
    from = 0;
  } else {
    from = 0;
  }
  // `var` counts too: it is hoisted, so a later var is never a use-before-init bug.
  const declRe = /(?:^|[;{}\n])\s*(?:var|const|let)\s+([A-Za-z_$][\w$]*)\s*=/g;
  const firstDecl = {};
  let m;
  while ((m = declRe.exec(body))) {
    if (!(m[1] in firstDecl)) firstDecl[m[1]] = m.index + m[0].indexOf(m[1]);
  }
  const bad = [];
  Object.keys(firstDecl).forEach((name) => {
    const useRe = new RegExp('(^|[^\\w$.:\'"])' + name + '\\b', 'g');
    let u;
    while ((u = useRe.exec(body))) {
      const at = u.index + u[1].length;
      if (at < firstDecl[name]) { bad.push(name); break; }
    }
  });
  return bad;
}

// ------------------------------------------------------------------- asserts
let pass = 0, fail = 0;
function check(name, cond, extra) {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else { fail++; console.log('  ✗ ' + name + (extra ? '  — ' + extra : '')); }
}

// --- N: the mobile layer — the game has to be playable on a phone -----------
// Regression: the touch pads needed a hidden Settings toggle, sat on top of the
// menus/minigames eating their taps, laid five 48px ability buttons plus a 120px
// d-pad across one row (wider than a phone), never released the JUMP key, and the
// canvas was sized from innerHeight so mobile toolbars clipped the ground away.
{
  console.log('\n===== mobile playability =====');
  ['index.html', 'index.standalone.html'].forEach((file) => {
    const html = fs.readFileSync(path.join(ROOT, file), 'utf8');
    check(file + ': the viewport opts into safe areas', /name="viewport"[^>]*viewport-fit=cover/.test(html));
    check(file + ': touch pads auto-enable on touch devices and are remembered',
      /var TOUCH_DEVICE = /.test(html) && /storedMobileMode === null \? TOUCH_DEVICE/.test(html));
    check(file + ': the canvas is sized from the visual viewport',
      /function viewportSize\(\)/.test(html) && /window\.visualViewport/.test(html));
    // Landscape hands the arena the height (the thumb clusters hug the side edges there
    // instead of sitting under it), portrait reserves room for the pads below it, and the
    // scale is capped at 1 so the 900x500 bitmap is never stretched and blurred.
    const reserved = (/var reserved = mobileMode \? \(landscape \? (\d+) : (\d+)\) : (\d+);/.exec(html) || []).slice(1).map(Number);
    check(file + ': the canvas fills the play area but never upscales (no blur)',
      reserved.length === 3 && reserved[0] <= 40 && reserved[1] >= 120 && reserved[2] >= 120 &&
      /var s = Math\.min\(maxW \/ CW, maxH \/ CH, 1\);/.test(html),
      'reserved=' + reserved.join('/'));
    check(file + ': in portrait the arena centres above the pads, not under them',
      /body\.mob-hud #playArea \{ align-items: center; padding-bottom: calc\(128px \+ env\(safe-area-inset-bottom\)\); \}/.test(html));
    // 120Hz phones ran the whole fight at double speed until the loop became fixed-step.
    // Counting the steps is not enough: a catch-up burst used to paint every one of them,
    // so a phone that fell behind did 3x the drawing per frame and stayed behind.
    check(file + ': the game runs on a fixed 60Hz step instead of one step per frame',
      /var FRAME = \{ last: 0, acc: 0, step: 1000 \/ 60, maxSteps: 3 \};/.test(html) &&
      /function gameStep\(skipDraw\) \{/.test(html) &&
      /while \(FRAME\.acc >= FRAME\.step && steps < FRAME\.maxSteps\)/.test(html) &&
      /var lastStep = !\(FRAME\.acc >= FRAME\.step && steps < FRAME\.maxSteps\);/.test(html) &&
      /gameStep\(!lastStep\);/.test(html) &&
      !/function gameStep\([^)]*\)[\s\S]{0,200}?requestAnimationFrame\(gameLoop\)[\s\S]{0,40}?loopFrameArmed = true/.test(html));
    check(file + ': catch-up steps skip the drawing entirely',
      /\/\/ === DRAW ===\n      if \(!skipDraw\) \{/.test(html));
    check(file + ': a backgrounded tab pauses instead of losing the run',
      /addEventListener\('visibilitychange'/.test(html) && /if \(document\.hidden && gameState === 'playing'\)/.test(html));
    check(file + ': the canvas is not re-fitted on every URL-bar twitch',
      /lastCanvasBox/.test(html) && /if \(box === lastCanvasBox\)/.test(html));
    check(file + ': thumb pads keep their hold when the finger slides off',
      /lostpointercapture/.test(html) && /setPointerCapture/.test(html) &&
      !/addEventListener\('pointerleave', release\)/.test(html));
    check(file + ': a lift anywhere releases the pad it belongs to',
      /window\.addEventListener\('pointerup', function \(e\) \{ releaseMobPointer\(e\.pointerId\); \}\)/.test(html));
    check(file + ': the fixed-size minigame boards scale to the screen', /function fitMiniArenas/.test(html));
    check(file + ': pads use pointer events (touch and mouse)', /addEventListener\('pointerdown', press\)/.test(html));
    check(file + ': the old touch-only handlers are gone',
      !/getElementById\('mobBtnAtk'\)\.addEventListener\('touchstart'/.test(html));
    check(file + ': JUMP is released when the thumb lifts', /function\(\) \{ keys\.delete\(' '\); \}/.test(html));
    check(file + ': the pads are hidden over menus and minigames', /function syncMobileControls\(\)/.test(html));
    check(file + ': the HUD collapses on narrow screens',
      /\.hud-lbl, #expWrap, #ultBtnRow \{ display: none !important; \}/.test(html));
    check(file + ': the touch pad shrinks on tiny screens',
      /\.mob-ability \{ width: 34px; height: 34px;/.test(html) && /\.mob-dir \{ width: 46px; height: 46px; \}/.test(html));
    check(file + ': the cutscene stacks instead of clipping on a phone', /#cutsceneScreen \{ flex-direction: column;/.test(html));
    check(file + ': short menu screens scroll instead of hiding PLAY',
      /#menuScreen, #campaignScreen, #settingsScreen \{\s*\n\s*overflow-y: auto;/.test(html));
    check(file + ': the menu is capped to the screen and the character grid reflows',
      /#menuScreen > div \{ width: 100%; \}/.test(html) &&
      /#charGrid \{ grid-template-columns: repeat\(3, minmax\(0, 1fr\)\); \}/.test(html));
    check(file + ': the mode row wraps instead of stretching the menu',
      /flex gap-3 justify-center mb-4 flex-wrap/.test(html));
    check(file + ': the settings and campaign cards stay inside a narrow screen',
      /w-96 max-w-\[92vw\]/.test(html) && /w-80 max-w-\[92vw\]/.test(html));
  });
  // The published build and the standalone build must carry the same pads.
  const mobOf = (f) => {
    const html = fs.readFileSync(path.join(ROOT, f), 'utf8');
    const a = html.indexOf('<!-- Mobile Controls Overlay');
    const b = html.indexOf('<!-- Game UI -->');
    return a < 0 || b < 0 ? null : html.slice(a, b).split('\n').map((l) => l.trim()).join('\n');
  };
  const pads = mobOf('index.html');
  check('the touch pad markup exists in both files', pads !== null && mobOf('index.standalone.html') !== null);
  check('the touch pad markup is identical in both files', pads === mobOf('index.standalone.html'));
  // Both thumb clusters must fit side by side on a 320px-wide phone: the narrow-screen
  // breakpoint shrinks the pad to 104px and the five ability keys to 34px/gap 4.
  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  const narrow = /#dpadArea \{ width: 104px; \}/.test(html) && /#mobAbilityRow \{ gap: 4px; \}/.test(html);
  const dpadW = 104, rowW = 5 * 34 + 4 * 4, margins = 20;
  check('both thumb clusters fit a 320px phone without overlapping', narrow && dpadW + rowW + margins <= 320,
    'dpad=' + dpadW + ' row=' + rowW);
}

// --- O: animation rig, sprint, skins, cross-device saves ----------------------
{
  console.log('\n===== animation / content / saves =====');
  ['index.html', 'index.standalone.html'].forEach((file) => {
    const html = fs.readFileSync(path.join(ROOT, file), 'utf8');
    // One shared pose solver drives the player AND the grunts.
    check(file + ': a shared stick-figure rig exists',
      /function stickRig\(o\) \{/.test(html) && /function strokeLimb\(ox, oy, jx, jy, ex, ey\)/.test(html));
    check(file + ': the rig bends knees and elbows (two segments per limb)',
      /legs\.push\(\{ kx: kneeX, ky: kneeY, fx: footX, fy: footY \}\)/.test(html) &&
      /arms\.push\(\{ ex: elbowX, ey: elbowY, hx: handX, hy: handY \}\)/.test(html));
    check(file + ': the player is drawn from the rig, with joints visible',
      /const rig = stickRig\(\{ x: x, y: y, facing: facing, state: state, vy: vy/.test(html) &&
      /strokeLimb\(x, bbY, lg\.kx, lg\.ky, lg\.fx, lg\.fy\)/.test(html));
    // The crowd is the frame's biggest cost, so every enemy draws its whole skeleton in
    // one path with a single stroke() instead of five, and off-screen enemies draw nothing.
    check(file + ': ground enemies walk on the same rig, batched into one path',
      /var erg = stickRig\(\{[\s\S]{0,200}?legLen: 13/.test(html) &&
      /ctx\.moveTo\(dx, wHip\); ctx\.lineTo\(elg\.kx, elg\.ky\); ctx\.lineTo\(elg\.fx, elg\.fy\);/.test(html) &&
      /ctx\.moveTo\(dx, wSh \+ 10\); ctx\.lineTo\(ear\.ex, ear\.ey\); ctx\.lineTo\(ear\.hx, ear\.hy \+ 2\);/.test(html) &&
      /if \(dx < -70 \|\| dx > CW \+ 70\) return;/.test(html) &&
      !/strokeLimb\(dx, wHip, elg\.kx, elg\.ky, elg\.fx, elg\.fy\)/.test(html));
    check(file + ': idle / walk / sprint / jump all have their own pose',
      /var sprint = state === 'sprint';/.test(html) && /if \(state === 'jump'\) \{\n\s*\/\/ Rising/.test(html));
    check(file + ': sprint is reachable without an extra button (hold a direction)',
      /const SPRINT_HOLD_FRAMES = 27, SPRINT_SPEED_MULT = 1.3;/.test(html) &&
      /var sprinting = wantsMove && \(sprintHold > SPRINT_HOLD_FRAMES \|\| shiftHeld\)/.test(html));
    check(file + ': sprint is a real state, entered from the movement state machine',
      /stick\.state = sprinting \? 'sprint' : 'walk'/.test(html));
    check(file + ': landing squashes the knees then recovers',
      /let landSquash = 0;/.test(html) && /landSquash = Math\.min\(9, 3 \+ stick\.vy \* 0\.6\)/.test(html) &&
      /if \(landSquash > 0\) landSquash = Math\.max\(0, landSquash - 1\.6\)/.test(html));

    // Werewolf skin
    check(file + ': the werewolf skin is in the Halloween skin list',
      /id: 'fighter_werewolf', char: 'fighter', name: 'Werewolf'/.test(html));
    check(file + ': the werewolf skin is drawn (ears, snout, claws, tail)',
      /selectedSkin === 'fighter_werewolf'/.test(html) &&
      /\/\/ Snout/.test(html) && /\/\/ Claws on both hands/.test(html) && /\/\/ Ears/.test(html));
    check(file + ': the werewolf perk is wired to real damage',
      /selectedSkin === 'fighter_werewolf'\) \{\s*\n\s*return \(typeof playerHP === 'number'/.test(html));

    // Cross-device / cross-account saves
    check(file + ': storage is wrapped so a blocked localStorage cannot kill the game',
      /var localStorage = \(function \(\) \{/.test(html) && /getItem: get, setItem: set, removeItem: del/.test(html));
    check(file + ': numeric saves are healed instead of loading as NaN',
      /function loadNum\(key, fallback\)/.test(html) && /let totalPoints = loadNum\('sm_totalPoints'\)/.test(html));
    check(file + ': saves carry a version that migrates old data',
      /const SAVE_VERSION = 3, BUILD = '3\.2\.0';/.test(html) && /function migrateSave\(\)/.test(html) &&
      /localStorage\.setItem\('sm_saveVersion', SAVE_VERSION\)/.test(html));
    check(file + ': the menu shows the build so a second device can be checked',
      /id="buildStamp"/.test(html));
    // Regression: a round started after a death kept the previous round's empty HP bar
    // until the first hit, because fullReset() set playerHP without refreshing the HUD.
    check(file + ': a fresh round refreshes the HP / EXP HUD',
      /playerHP = PLAYER_MAX_HP_CURRENT; attackCooldown = 0;\n(?:\s*\/\/[^\n]*\n)+\s*updateHPBar\(\); updateEXPBar\(\); updateShieldBar\(\);/.test(html));
    check(file + ': a fresh round clears the sprint and landing timers',
      /landSquash = 0; sprintHold = 0;/.test(html));
  });
  // Both shipped files must stay identical — they are the same game.
  const a1 = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  const a2 = fs.readFileSync(path.join(ROOT, 'index.standalone.html'), 'utf8');
  check('index.html and index.standalone.html are the same build', a1 === a2);

  // Every rule above is a text match, and text matches keep passing happily while the
  // page itself refuses to run. An edit that landed a property outside its object left
  // `'CODE': { ... }` as a bare statement inside a function: one stray ':' and the whole
  // game was a black screen while all 344 checks stayed green. So actually parse the
  // inline script of each shipped file, the way the browser has to.
  ['index.html', 'index.standalone.html'].forEach((file) => {
    const html = fs.readFileSync(path.join(ROOT, file), 'utf8');
    const m = /<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/i.exec(html);
    let err = null;
    if (!m) err = 'no inline script found';
    else {
      try { new vm.Script(m[1], { filename: file }); }
      catch (e) { err = e.stack.split('\n').slice(0, 2).join(' '); }
    }
    check(file + ': the inline script parses like a browser would', !err, err || '');
  });

  // The redeem table has to stay a real object: one entry per line, all inside CODE_REWARDS.
  ['index.html', 'index.standalone.html'].forEach((file) => {
    const html = fs.readFileSync(path.join(ROOT, file), 'utf8');
    const block = /var CODE_REWARDS = \{([\s\S]*?)\n    \};/.exec(html);
    const body = block ? block[1] : '';
    check(file + ': the redeem codes live inside CODE_REWARDS',
      !!block && /'THEMINHCOOL65': \{ points: 650, bossPts: 0 \},/.test(body) &&
      /'2212022019\.192010': \{ points: 30000, bossPts: 1000 \},/.test(body));
  });
}

// --- P: the frame clock must be refresh-rate independent ---------------------
// A 90/120Hz phone used to run the whole fight at 1.5-2x speed because the game advanced
// one step per animation frame. The real scheduler is lifted out of the shipped file and
// driven with fake timestamps at 120Hz, 60Hz and 30Hz.
{
  console.log('\n===== death mode =====');
  ['index.html', 'index.standalone.html'].forEach((file) => {
    const html = fs.readFileSync(path.join(ROOT, file), 'utf8');
    check(file + ': death mode is a selectable mode with its own button',
      /<button id="modeDeath"[^>]*>☠️ DEATH<\/button>/.test(html) &&
      /document\.getElementById\('modeDeath'\)\.addEventListener\('click', \(\) => selectMode\('death'\)\)/.test(html) &&
      /document\.getElementById\('modeDeath'\)\.className = m === 'death'/.test(html));
    // 100 waves of the existing 10-second clock: 600 fixed steps each.
    check(file + ': death mode is 100 waves of 10 seconds',
      /const DEATH_TOTAL_WAVES = 100;/.test(html) && /const WAVE_FRAMES = 600;/.test(html) &&
      /if \(wave > DEATH_TOTAL_WAVES && !deathRunWon\) \{/.test(html));
    // The curve has to rise and still stop: HP 6x, damage 2.5x, i.e. beatable.
    check(file + ': enemies ramp in HP and damage but the curve is capped',
      /const DEATH_HP_STEP = 0\.05, DEATH_HP_CAP = 6;/.test(html) &&
      /const DEATH_DMG_STEP = 0\.015, DEATH_DMG_CAP = 2\.5;/.test(html) &&
      /if \(deathHpMult\(\) > 1\) baseHp = Math\.round\(baseHp \* deathHpMult\(\)\);/.test(html) &&
      /if \(deathDmgMult\(\) > 1 && !noDeathScale\) dmg = Math\.max\(1, Math\.round\(dmg \* deathDmgMult\(\)\)\);/.test(html));
    check(file + ': a boss lands on every tenth wave',
      /if \(wave % 10 === 0\) spawnDeathBoss\(wave\);/.test(html) &&
      /function spawnDeathBoss\(w\) \{/.test(html) &&
      // Bosses scale on a gentler curve than the trash, so the wave-100 trio stays a fight.
      /function deathBossHpMult\(\) \{ return deathOn\(\) \? Math\.min\(2\.5, 1 \+ 0\.02 \* \(deathWave\(\) - 1\)\) : 1; \}/.test(html) &&
      /var mult = deathBossHpMult\(\);/.test(html) &&
      /if \(deathOn\(\)\) return; \/\/ death mode fields its own bosses every 10th wave/.test(html));
    check(file + ': the field gets denser and faster every wave',
      /deathOn\(\) \? Math\.min\(9, 3 \+ Math\.floor\(wave \/ 12\)\) : SPAWN_COUNT/.test(html) &&
      /var spawnGap = deathOn\(\) \? Math\.max\(180, Math\.round\(SPAWN_INTERVAL \/ \(1 \+ 0\.04 \* wave\)\)\) : SPAWN_INTERVAL;/.test(html) &&
      /wave >= 20 && r < 0\.16/.test(html) && /wave >= 3 && r < 0\.70/.test(html));
    // Every enemy from every mode: heavies cycle, the horde arrives, and the tank/speed
    // pair keeps its normal-mode stats instead of riding the death ramp.
    check(file + ': every enemy from every mode shows up in death mode',
      /var DEATH_HEAVY_ROSTER = \['necro', 'sniper', 'medic', 'big_gunner', 'giant_gunner', 'titan_gunner', 'titan', 'boss'\];/.test(html) &&
      /var type = DEATH_HEAVY_ROSTER\[deathHeavyIdx % DEATH_HEAVY_ROSTER\.length\];/.test(html) &&
      /function spawnDeathZombies\(\)/.test(html) &&
      /function updateDeathSpawns\(\)/.test(html) &&
      /if \(deathOn\(\) && !campaignMode && !phantomMissionActive\) updateDeathSpawns\(\);/.test(html) &&
      /deathRunWon = false; deathHeavyTimer = 0; deathHeavyIdx = 0; deathZombieTimer = 0;/.test(html));
    check(file + ': the tank and speed pair is never made harder in death mode',
      /deathOn\(\) && \(mb\.type === 'tank' \|\| mb\.type === 'speed'\)\);/.test(html) &&
      /if \(deathDmgMult\(\) > 1 && !noDeathScale\)/.test(html) &&
      // their HP comes straight from the shared constants, with no death multiplier applied
      /hp: gameMode === 'easy' \? EASY_TANK_HP : TANK_HP, maxHp: gameMode === 'easy' \? EASY_TANK_HP : TANK_HP, speed: TANK_SPD/.test(html) &&
      /hp: gameMode === 'easy' \? EASY_SPEED_HP : SPEED_HP, maxHp: gameMode === 'easy' \? EASY_SPEED_HP : SPEED_HP, speed: SPEED_SPD/.test(html));
    check(file + ': clearing wave 100 is a win with a payout, then endless',
      /grantPoints\(5000\); bossPoints \+= 25; savePoints\(\);/.test(html) &&
      /localStorage\.setItem\('sm_deathCleared', 'true'\)/.test(html) &&
      /'endless continues — good luck'/.test(html));
    check(file + ': the best wave is kept and shown in the menu',
      /let deathBest = loadNum\('sm_deathBest'\);/.test(html) &&
      /localStorage\.setItem\('sm_deathBest', deathBest\)/.test(html) &&
      /id="deathBestLine"/.test(html) &&
      /updateDeathBestLine\(\);\n    \/\/ ==================== SKIN UI/.test(html));
    check(file + ': the death HUD shows the wave clock, and the death screen shows the wave',
      /'☠️ WAVE ' \+ wave \+ \(wave <= DEATH_TOTAL_WAVES/.test(html) &&
      /'☠️ Wave ' \+ wave \+ ' \/ ' \+ DEATH_TOTAL_WAVES/.test(html));
  });

  console.log('\n===== boot safety =====');
  // Regression: a removed feature left `bar: bossrushBar` pointing at a function that no
  // longer existed. The ReferenceError killed the whole boot IIFE, so the menu showed 0
  // points and PLAY did nothing. Every soundtrack bar named in the theme table must exist.
  ['index.html', 'index.standalone.html'].forEach((file) => {
    const html = fs.readFileSync(path.join(ROOT, file), 'utf8');
    const table = (/var THEME_TRACKS = \{[\s\S]*?\n    \};/.exec(html) || [])[0] || '';
    const bars = [...table.matchAll(/bar: ([A-Za-z_$][\w$]*)/g)].map((m) => m[1]);
    const missing = bars.filter((b) => !new RegExp('function ' + b + '\\(ac, dest, t0, bar, step\\)').test(html));
    check(file + ': every soundtrack bar in the theme table is a real function',
      bars.length >= 12 && missing.length === 0, 'bars=' + bars.length + ' missing=' + missing.join(','));
    // And the energy balance is painted on load, not only after the first kill.
    check(file + ': the energy balance is painted on load',
      /updateMenuPoints\(\); updateCharLockUI\(\); updateCandyUI\(\);/.test(html));
    // The ninja's dash button must call a function that exists.
    check(file + ': the ninja dash button calls a real function',
      /selectedChar === 'ninja' \? performNinjaFarDash\(\)/.test(html));
    // Regression: a stray mini-boss line landed inside dealDamageToDummy and threw
    // `mb is not defined` on every punch, so nothing could ever be killed.
    const dummyFn = (/function dealDamageToDummy\(d, dmg, source\) \{[\s\S]*?\n    \}/.exec(html) || [])[0] || '';
    check(file + ': dealing damage to a dummy never touches a mini-boss',
      dummyFn.length > 300 && !/\bmb\s*\./.test(dummyFn), 'bodyLen=' + dummyFn.length);
    // Regression: the Halloween strip removed the line that actually applied the damage,
    // so mini-bosses printed a -dmg number and never lost HP. Fighters showed the number
    // and nothing died — the tank, necro, snipers, titan and every DEATH heavy were immortal.
    const mbFn = (/function dealDamageToMiniBoss\(mb, dmg, source\) \{[\s\S]*?\n    \}/.exec(html) || [])[0] || '';
    check(file + ': damaging a mini-boss actually subtracts its HP',
      mbFn.length > 300 &&
      /mb\.hp -= dmg; mb\.hitFlash = 6; vampireHeal\(dmg\);/.test(mbFn) &&
      mbFn.indexOf('mb.hp -= dmg') < mbFn.indexOf('if (mb.hp <= 0)'),
      'bodyLen=' + mbFn.length);
    // Energy rate: 0.25 an enemy, 0.5 a boss. The kill counter already pays one enemy's
    // share, so the boss payout is the top-up.
    check(file + ': energy pays 0.25 an enemy and 0.5 a boss',
      /var ENERGY_PER_KILL = 0\.25, ENERGY_PER_BOSS = 0\.5;/.test(html) &&
      /function addEnergyForBoss\(\) \{ addCandy\(ENERGY_PER_BOSS - ENERGY_PER_KILL\); \}/.test(html));
  });

  console.log('\n===== frame clock =====');
  ['index.html', 'index.standalone.html'].forEach((file) => {
    const html = fs.readFileSync(path.join(ROOT, file), 'utf8');
    const frameDecl = (/var FRAME = \{[^}]*\};/.exec(html) || [])[0];
    const start = html.indexOf('function gameLoop(ts) {');
    const end = start < 0 ? -1 : html.indexOf('\n    }\n', start);
    check(file + ': the fixed-step scheduler is present', !!frameDecl && start >= 0 && end > start);
    if (!frameDecl || start < 0 || end < 0) return;
    const loopSrc = html.slice(start, end + 7);
    const make = new Function([
      "var gameState = 'playing', animFrameId = null, steps = 0;",
      'var pending = [], nextId = 1;',
      'function requestAnimationFrame(fn) { pending.push(fn); return nextId++; }',
      'function gameStep() { steps++; }',
      frameDecl,
      loopSrc,
      // the real build arms the first frame at startup, so do the same here
      'requestAnimationFrame(gameLoop);',
      'return {',
      '  tick: function (ts) { var f = pending; pending = []; for (var i = 0; i < f.length; i++) f[i](ts); },',
      '  steps: function () { return steps; },',
      '  raf: function () { return animFrameId; },',
      '  setState: function (s) { gameState = s; },',
      '  reset: function () { steps = 0; }',
      '};'
    ].join('\n'));
    const run = (hz, seconds) => {
      const T = make();
      const dt = 1000 / hz;
      const frames = Math.round(hz * seconds);
      for (let i = 1; i <= frames; i++) T.tick(i * dt);
      return T;
    };
    const at120 = run(120, 1);
    check(file + ': 120Hz advances ~60 steps per second (not 120)',
      Math.abs(at120.steps() - 60) <= 1, 'steps=' + at120.steps());
    const at60 = run(60, 1);
    check(file + ': 60Hz advances ~60 steps per second',
      Math.abs(at60.steps() - 60) <= 1, 'steps=' + at60.steps());
    // At 30Hz two steps land per frame; the accumulator quantises a little, so allow 3.
    const at30 = run(30, 1);
    check(file + ': 30Hz catches up to ~60 steps per second',
      Math.abs(at30.steps() - 60) <= 3, 'steps=' + at30.steps());
    check(file + ': a running game keeps its next frame armed', at60.raf() !== null);
    // A long stall (tab switch, GC) must not fast-forward dozens of frames at once.
    const stall = make();
    stall.tick(16.7); stall.tick(5000);
    check(file + ': a 5s stall advances at most the 3 catch-up steps',
      stall.steps() <= 1 + 3, 'steps=' + stall.steps());
    // Pausing stops the chain entirely; the wrapper must not keep spinning.
    const paused = make();
    paused.tick(16.7);
    paused.setState('paused');
    paused.tick(33.4);
    check(file + ': pausing stops the scheduler', paused.raf() === null);
  });
}

// --- Q: the shared rig hands out sane joints in every state ------------------
{
  console.log('\n===== rig joints =====');
  ['index.html', 'index.standalone.html'].forEach((file) => {
    const html = fs.readFileSync(path.join(ROOT, file), 'utf8');
    const g = html.indexOf('function stickRig(o) {');
    const h = html.indexOf('// A two-segment limb');
    if (g < 0 || h < 0) { check(file + ': rig source found', false); return; }
    const rigSrc = html.slice(g, h);
    const at = (state, speed, vy, t, crouch) => {
      const mm = { exports: {} };
      new Function('module', 'exports', 'var time=' + t + ';' + rigSrc + ';module.exports={stickRig};')(mm, mm.exports);
      const r = mm.exports.stickRig({ x: 100, y: 380, facing: 1, state, speed: speed || 0, vy: vy || 0, crouch: crouch || 0, animTime: 6 });
      return r;
    };
    let bad = 0, detail = '';
    ['idle', 'walk', 'sprint', 'jump', 'kick', 'shoot', 'dash', 'grenade'].forEach((st) => {
      for (let t = 0; t < 80; t++) {
        const r = at(st, 6.5, (t % 20) - 10, t, 0);
        const vals = [r.headY, r.shoulderY, r.hipY, r.legs[0].fx, r.legs[0].fy, r.legs[1].fx, r.legs[1].fy, r.arms[0].hx, r.arms[1].hy];
        if (vals.some((v) => !isFinite(v))) { bad++; detail = st + '@' + t + ' NaN'; }
        if (!(r.headY < r.hipY)) { bad++; detail = st + '@' + t + ' head below hip'; }
      }
    });
    check(file + ': every state produces finite, connected joints', bad === 0, detail);
    const walkA = at('walk', 5, 0, 20, 0), walkB = at('walk', 5, 0, 40, 0);
    check(file + ': the walk cycle actually moves the feet',
      Math.abs(walkA.legs[0].fx - walkB.legs[0].fx) > 4 && Math.abs(walkA.legs[1].fx - walkB.legs[1].fx) > 4,
      'A=' + walkA.legs[0].fx.toFixed(1) + ' B=' + walkB.legs[0].fx.toFixed(1));
    check(file + ': one foot lifts while the other is planted',
      Math.abs(walkA.legs[0].fy - walkA.legs[1].fy) > 3,
      'feet=' + walkA.legs[0].fy.toFixed(1) + '/' + walkA.legs[1].fy.toFixed(1));
    const up = at('jump', 5, -14, 17, 0), down = at('jump', 5, 9, 17, 0);
    check(file + ': the jump tucks on the way up and reaches on the way down',
      up.legs[0].fy < down.legs[0].fy - 8, 'up=' + up.legs[0].fy.toFixed(1) + ' down=' + down.legs[0].fy.toFixed(1));
    const idle = at('idle', 0, 0, 30, 0), squash = at('idle', 0, 0, 30, 8);
    check(file + ': a landing squash drops the hips but keeps the feet planted',
      squash.hipY > idle.hipY + 2 && Math.abs(squash.legs[0].fy - idle.legs[0].fy) < 0.01,
      'hip ' + idle.hipY.toFixed(1) + '->' + squash.hipY.toFixed(1));
    const sprint = at('sprint', 6.5, 0, 20, 0);
    check(file + ': sprinting leans the body in without moving the feet line',
      sprint.lean > 0.05 && Math.abs(sprint.legs[0].fy - idle.legs[0].fy) < 12, 'lean=' + sprint.lean);
    const kick = at('kick', 0, 0, 17, 0);
    check(file + ': the kick throws the front foot far ahead of the hips',
      kick.legs[1].fx > 120, 'foot=' + kick.legs[1].fx.toFixed(1));
  });
}

// --- Q: the Taoist — the newest playable character ---------------------------
// The character card promises 120 HP, one half-health revival, 20% softer zombie hits
// and six abilities; every one of those is pinned here so a later edit cannot quietly
// drop an input, a damage number or the amulet's five blessings / five curses.
{
  console.log('\n===== taoist =====');
  ['index.html', 'index.standalone.html'].forEach((file) => {
    const html = fs.readFileSync(path.join(ROOT, file), 'utf8');
    const num = (re) => Number((re.exec(html) || [])[1]);

    check(file + ': the taoist has 120 HP', num(/const TAOIST_HP = (\d+);/) === 120,
      'hp=' + num(/const TAOIST_HP = (\d+);/));
    check(file + ': he revives once at half health',
      num(/const TAOIST_REVIVE_PCT = ([\d.]+)/) === 0.5 && /function reviveTaoist\(\)/.test(html) &&
      /playerHP = Math\.max\(1, Math\.floor\(PLAYER_MAX_HP_CURRENT \* revivePct\)\)/.test(html));
    check(file + ': the revival is spent, and only a new round restores it',
      /taoistReviveUsed = true;/.test(html) && /taoistReviveUsed = false;/.test(html) &&
      /gameState === 'gameover' && selectedChar === 'taoist' && !taoistReviveUsed/.test(html));
    check(file + ': zombies hit him 20% softer',
      num(/TAOIST_ZOMBIE_DMG_MULT = ([\d.]+)/) === 0.8 &&
      /selectedChar === 'taoist' \? Math\.max\(1, Math\.round\(ZOMBIE_DMG \* TAOIST_ZOMBIE_DMG_MULT\)\)/.test(html));

    // M1 — the thrown wooden sword has to actually reach the enemies.
    check(file + ': M1 throws a wooden sword that damages what it crosses',
      num(/TAOIST_SWORD_DMG = (\d+)/) === 14 && /function performTaoistSword\(\)/.test(html) &&
      /dealDamageToDummy\(d, s\.dmg, 'taoist'\)/.test(html) &&
      /dealDamageToMiniBoss\(m, s\.dmg, 'taoist'\)/.test(html));
    // Right click — a 2% heal for the taoist and every ally inside the ring.
    check(file + ': right click is a 2% heal pulse for him and nearby allies',
      num(/TAOIST_PULSE_HEAL_PCT = ([\d.]+)/) === 0.02 && /function performTaoistPulse\(\)/.test(html) &&
      /playerHP = Math\.min\(PLAYER_MAX_HP_CURRENT, playerHP \+ heal\)/.test(html) &&
      /Math\.abs\(a\.x - stick\.x\) > TAOIST_PULSE_RADIUS/.test(html));
 
    // 1 / 2 / 3 / E / F
    check(file + ': 1 raises three zombie allies',
      num(/TAOIST_ZOMBIE_COUNT = (\d+)/) === 3 && /function performTaoistZombies\(\)/.test(html));
    check(file + ': 2 seals three enemies so they cannot move or attack',
      num(/TAOIST_SEAL_TARGETS = (\d+)/) === 3 && /function performTaoistSeal\(\)/.test(html) &&
      /\.sealTimer = TAOIST_SEAL_DUR/.test(html));
    const amulets = (/const TAOIST_AMULETS = \[([\s\S]*?)\n    \];/.exec(html) || [])[1] || '';
    const blessings = (amulets.match(/good: true/g) || []).length;
    const curses = (amulets.match(/good: false/g) || []).length;
    check(file + ': E draws from five blessings and five curses',
      blessings === 5 && curses === 5 && /function performTaoistAmulet\(\)/.test(html),
      'good=' + blessings + ' bad=' + curses);
    check(file + ': the amulet really moves damage, speed and damage taken',
      /pickupDmgMult\(\)[\s\S]{0,90}taoistDmgMult\(\)/.test(html) &&
      /skinSpeedMult\(\)[^\n]*taoistSpdMult\(\)/.test(html) &&
      /dmg \* taoistTakenMult\(\)/.test(html));
    check(file + ': F spawns the big zombie',
      /function performTaoistBigZombie\(\)/.test(html) && /big_zombie_ally/.test(html));
    check(file + ': 3 is the 250-damage amulet, every 3s for 9s',
      num(/TAOIST_ULT_DMG = (\d+)/) === 250 && num(/TAOIST_ULT_TICK = (\d+)/) === 180 &&
      num(/TAOIST_ULT_DUR = (\d+)/) === 540, 'tick=' + num(/TAOIST_ULT_TICK = (\d+)/) +
      ' dur=' + num(/TAOIST_ULT_DUR = (\d+)/));
    check(file + ': the heaven amulet hits every enemy around it',
      /phantomHitAll\(taoistUltAmulet\.x, TAOIST_ULT_RADIUS, TAOIST_ULT_DMG, 'taoist'\)/.test(html));

    // Every input has to be wired on desktop AND on the phone pads.
    // Anchored on the key-1 line so the drawing / damage blocks of the same character
    // cannot be mistaken for the input handler.
    const taoistKeys = /\} else if \(selectedChar === 'taoist'\) \{\n\s*if \(e\.key === '1'\) performTaoistZombies\(\);\n(?:[^\n]*\n){4}/.exec(html);
    check(file + ': keyboard 1/2/3/E/F all reach the taoist kit',
      !!taoistKeys && /performTaoistZombies/.test(taoistKeys[0]) && /performTaoistSeal/.test(taoistKeys[0]) &&
      /performTaoistUlt/.test(taoistKeys[0]) && /performTaoistBigZombie/.test(taoistKeys[0]) &&
      /performTaoistAmulet/.test(taoistKeys[0]));
    check(file + ': left click / right click are sword and pulse',
      /if \(e\.button === 2\) performTaoistPulse\(\); else performTaoistSword\(\);/.test(html));
    // Punch and kick are drag sticks now, so the pads are wired through mobStick().
    check(file + ': the phone pads drive the same six abilities',
      /mobStick\('mobBtnAtk', mobPunch\)[\s\S]{0,2600}performTaoistSword/.test(html) &&
      /mobStick\('mobBtnKick', mobKick\)[\s\S]{0,3200}performTaoistPulse/.test(html) &&
      /function mobAbility1\(\)[\s\S]{0,700}performTaoistZombies/.test(html) &&
      /function mobAbility2\(\)[\s\S]{0,700}performTaoistSeal/.test(html) &&
      /function mobAbility3\(\)[\s\S]{0,700}performTaoistUlt/.test(html) &&
      /function mobAbilityF\(\)[\s\S]{0,700}performTaoistBigZombie/.test(html) &&
      /function mobAbilityE\(\)[\s\S]{0,900}performTaoistAmulet/.test(html));

    // The look: yin-yang hat, amulet over the left eye, wooden sword in hand.
    check(file + ': he wears the yin-yang hat and the left-eye amulet',
      /Yin-yang hat/.test(html) && /Talisman paper over the left eye/.test(html) &&
      /Spinning yin-yang disc/.test(html));
    check(file + ': he carries a wooden sword', /Wooden sword held in the front hand/.test(html));

    // The character draw blocks all sit ABOVE the shared `armY` const inside
    // drawStickman. Reading a declaration that comes later in the same function
    // throws a temporal-dead-zone ReferenceError on EVERY frame; the loop guard
    // swallows it, so the round silently freezes with a frozen canvas. Source-text
    // checks cannot see that, so lint the function for use-before-declaration.
    const tdzProbe = 'function f() {\n  var a = armY + 18;\n  const armY = 1;\n  return a;\n}\n';
    check(file + ': the TDZ guard really detects a use before declaration',
      tdzOffenders(tdzProbe).includes('armY'), JSON.stringify(tdzOffenders(tdzProbe)));
    const offenders = tdzOffenders(html);
    check(file + ': drawStickman never reads a declaration before it exists',
      offenders.length === 0, 'reads-before-declaration: ' + offenders.join(', '));

    // Menu entry + unlock gate: Taoist Quest 1, not points.
    check(file + ': the menu shows the taoist card behind a quest gate',
      /id="charTaoist"/.test(html) && /id="taoistLock"/.test(html) &&
      /if \(!taoistQuestUnlocked\(\)\)/.test(html) &&
      !/c === 'taoist' && totalPoints >= 1200/.test(html));
    check(file + ': the taoist unlock is permanent, not a rental',
      /if \(c === 'taoist'\) return; \/\/ permanent/.test(html));

    // The quest system: live daily board + taoist line that gates the character.
    const questDefs = (/var TAOIST_QUEST_DEFS = \[([\s\S]*?)\n    \];/.exec(html) || [])[1] || '';
    check(file + ': the taoist line has exactly five quests',
      (questDefs.match(/\{ id: \d+/g) || []).length === 5, 'defs=' + (questDefs.match(/\{ id: \d+/g) || []).length);
    check(file + ': taoist quest 1 unlocks him and quest 5 ascends him',
      /UNLOCKS TAOIST/.test(questDefs) && /ASCENDS TAOIST/.test(questDefs) &&
      /taoistQuestUnlocked\(\) \{ return isCharBought\('taoist'\) \|\| taoistQuestsDone\(\) >= 1; \}/.test(html) &&
      /if \(done >= 1 && !boughtTaoist\)/.test(html) &&
      /if \(done >= quests\.length && !taoistAscended\)/.test(html));
    check(file + ': ascension buffs HP, damage and the revival',
      num(/const TAOIST_HP_ASCENDED = (\d+)/) === 160 &&
      num(/TAOIST_ASCENDED_DMG_MULT = ([\d.]+)/) === 1.25 &&
      num(/TAOIST_REVIVE_PCT_ASCENDED = ([\d.]+)/) === 0.75 &&
      /function taoistMaxHp\(\) \{ return taoistAscendedNow\(\) \? TAOIST_HP_ASCENDED : TAOIST_HP; \}/.test(html) &&
      /taoistAmuletMult\('dmg'\) \* \(taoistAscendedNow\(\) \? TAOIST_ASCENDED_DMG_MULT : 1\)/.test(html));
    check(file + ': the daily board is driven by real gameplay and pays out',
      /function tickQuestProgress\(\)/.test(html) && /tickQuestProgress\(\);/.test(html) &&
      /function advanceQuestProgress\(kind, amount\)/.test(html) &&
      /advanceQuestProgress\('kills', dk\)/.test(html) &&
      /advanceQuestProgress\('points', dp\)/.test(html) &&
      /advanceQuestProgress\('rounds', 1\)/.test(html) &&
      /grantPoints\(paid\);/.test(html));
    check(file + ': a finished daily quest counts toward taoist quest 3',
      /stats\.dailies \+= finished\.length/.test(html) &&
      /metric: 'dailies'/.test(html) &&
      /q\.progress = Math\.min\(q\.goal, stats\[q\.metric\] \|\| 0\)/.test(html));

    // Dying outside a campaign used to freeze the canvas with no game-over screen, which
    // left a phone player with no way out (there is no ESC key).
    check(file + ': a normal-mode death reveals the game-over screen',
      /if \(gameState === 'gameover'\) \{\s*var gosScreen = document\.getElementById\('gameoverScreen'\)/.test(html) &&
      /if \(gosScreen && gosScreen\.classList\.contains\('hidden'\)\)/.test(html));
    check(file + ': RETRY restarts a non-campaign round instead of sitting on a dead screen',
      /if \(campaignMode\) \{ launchCampaignLevel\(campaignLevel\); return; \}[\s\S]{0,220}fullReset\(\); gameState = 'playing'; resumeGameLoop\(\);/.test(html));
  });
}

// --- W: skins, energy points, The Hollow and the drag sticks ------------------
{
  console.log('\n===== skins / energy / hollow / sticks =====');
  ['index.html', 'index.standalone.html'].forEach((file) => {
    const html = fs.readFileSync(path.join(ROOT, file), 'utf8');
    const num = (re) => Number((re.exec(html) || [])[1]);

    check(file + ': the Hollow skin is in the skin grid',
      /id: 'fighter_hollow', char: 'fighter', name: 'The Hollow'/.test(html));
    check(file + ': the Hollow costs a flat 150 energy',
      /id: 'fighter_hollow'[\s\S]{0,160}price: 150/.test(html) &&
      /var skCost = sk\.price \|\| sk\.cost \* SKIN_COST_MULT;/.test(html));
    check(file + ': the Hollow is x1.3 damage with x3 speed (the x3 damage is gone)',
      /function hollowOn\(\) \{ return selectedSkin === 'fighter_hollow'; \}/.test(html) &&
      /if \(hollowOn\(\)\) return 1\.3;/.test(html) &&
      /\* \(hollowOn\(\) \? 3 : 1\)/.test(html) &&
      /if \(hollowOn\(\)\) return 3;/.test(html) === false);

    // ---- energy points + waves -------------------------------------------
    check(file + ': energy is earned by playing, not by the calendar',
      /var ENERGY_PER_KILL = 0\.25, ENERGY_PER_BOSS = 0\.5;/.test(html) &&
      /function addEnergyForKill\(n\) \{ addCandy\(\(n \|\| 1\) \* ENERGY_PER_KILL\); \}/.test(html) &&
      /function addEnergyForBoss\(\) \{ addCandy\(ENERGY_PER_BOSS - ENERGY_PER_KILL\); \}/.test(html) &&
      /if \(gameMode !== 'sandbox'\) addEnergyForBoss\(\);/.test(html) &&
      /if \(gameMode !== 'sandbox'\) addEnergyForKill\(gained\);/.test(html));
    check(file + ': energy is saved under its own key and old candy carries over',
      /let candy = loadNum\('sm_energy'\);/.test(html) &&
      /var _legacyCandy = loadNum\('sm_candy'\)/.test(html) &&
      /localStorage\.setItem\('sm_energy', candy\)/.test(html));
    check(file + ': every skin is priced in energy',
      /skCost \+ ' ⚡'/.test(html) &&
      /id="skinEnergy"/.test(html) &&
      /energy — click to buy \/ equip/.test(html) &&
      /else if \(candy >= skCost\) \{/.test(html));
    check(file + ': a wave is 10 seconds and the HUD counts them',
      /const WAVE_FRAMES = 600;/.test(html) &&
      /let wave = 1, waveTimer = 0;/.test(html) &&
      /if \(waveTimer >= WAVE_FRAMES\) \{\s*\n\s*waveTimer = 0; wave\+\+; updateWaveUI\(\);/.test(html) &&
      /id="waveCount"/.test(html) &&
      /wave = 1; waveTimer = 0; updateWaveUI\(\);/.test(html));
    check(file + ': no halloween content is left in the game',
      /id="modeHalloween"/.test(html) === false &&
      /id="halloweenShopBtn"/.test(html) === false &&
      /id="pumpkinBossBtn"/.test(html) === false &&
      /id="bgSetHalloween"/.test(html) === false &&
      /PUMPKIN_PHASE_HP/.test(html) === false &&
      /function halloweenOn\(\)/.test(html) === false &&
      /SOUL STORM/.test(html) === false &&
      /sm_candy', candy/.test(html) === false);
    check(file + ': the skins themselves survive the purge',
      /const SKINS = \[/.test(html) &&
      /id: 'fighter_ghost'/.test(html) &&
      /id: 'fighter_werewolf'/.test(html) &&
      /id: 'fighter_hollow'/.test(html) &&
      /id="skinGrid"/.test(html) &&
      /function renderSkins\(\)/.test(html));
    check(file + ': S drops a draggable mini sky laser for 4 dmg every 0.75s',
      num(/HOLLOW_LASER_DMG = (\d+)/) === 4 &&
      num(/HOLLOW_LASER_TICK = (\d+)/) === 45 &&
      /function toggleHollowLaser\(\)/.test(html) &&
      // A SKIN ability, so S is bound outside the per-character branches.
      /keys\.add\(e\.key\);\s*\/\/ The Hollow's sky laser is a SKIN ability[\s\S]{0,160}if \(selectedSkin === 'fighter_hollow' && e\.key\.toLowerCase\(\) === 's'\) toggleHollowLaser\(\);/.test(html) &&
      /hollowLaser\.x = Math\.max\(30, Math\.min\(CW - 30, mouseX\)\);/.test(html) &&
      /dealDamageToDummy\(d, HOLLOW_LASER_DMG, 'laser'\)/.test(html) &&
      /hollowLaser\.cd < HOLLOW_LASER_TICK/.test(html),
      'dmg=' + num(/HOLLOW_LASER_DMG = (\d+)/) + ' tick=' + num(/HOLLOW_LASER_TICK = (\d+)/));
    check(file + ': the beam is drawn and can be dragged by a finger too',
      /function drawHollowLaser\(\)/.test(html) &&
      /drawHollowLaser\(\); drawStickman\(\);/.test(html) &&
      /addEventListener\('touchmove'[\s\S]{0,400}mouseX = \(t\.clientX - rect\.left\)/.test(html));
    check(file + ': the phone gets its own S button for the Hollow ability',
      /<button id="mobBtnS" class="mob-btn mob-ability" style="display:none;">S<\/button>/.test(html) &&
      /function refreshMobSButton\(\)/.test(html) &&
      /var want = hollowOn\(\) \? 'inline-flex' : 'none';/.test(html) &&
      /refreshMobSButton\(\);/.test(html) &&
      /mobTap\('mobBtnS', function\(\) \{ if \(gameState === 'playing' && hollowOn\(\)\) toggleHollowLaser\(\); \}\);/.test(html));

    // ---- skins are universal -----------------------------------------------
    check(file + ': every skin works on every character',
      /if \(selectedSkin === 'fighter_werewolf'\)/.test(html) &&
      /if \(selectedSkin === 'mage_witch'\) return 1\.2;/.test(html) &&
      /if \(selectedSkin === 'hyper_spirit'\) return 2;/.test(html) &&
      /if \(selectedSkin === 'phantom_reaper'\) return 1\.5;/.test(html) &&
      /selectedSkin === 'phantom_reaper' \? 1\.5 : 1/.test(html) &&
      /selectedSkin === 'fighter_zombie' \? 0\.88 : 1/.test(html) &&
      // The Vampire skin still heals full damage; the shop adds lifesteal on the same hook.
      /var heal = selectedSkin === 'ninja_vampire' \? Math\.round\(dmg\) : 0;/.test(html) &&
      /lifestealPool \+= dmg \* steal;/.test(html) &&
      /if \(selectedSkin === 'fighter_ghost' && ghostDodgeCharges > 0\)/.test(html) &&
      /if \(selectedSkin === 'fighter_ghost'\) \{ ghostDodgeTimer\+\+;/.test(html) &&
      /if \(selectedChar === 'fighter' && selectedSkin ===/.test(html) === false,
      'a leftover char+skin gate is still in the page');
    check(file + ': the skin HP bonus applies to every character',
      /function skinHpMult\(\) \{ return \(selectedSkin === 'fighter_zombie' \? 1\.25 : selectedSkin === 'soldier_skeleton' \? 1\.2 : selectedSkin === 'pharaoh' \? 1\.3 : 1\) \* \(selectedSkin === 'wrathful_lion' && wrathfulAllowed\(\) \? 1\.5 : 1\); \}/.test(html) &&
      // Every round start goes through the one per-character HP table, skin included.
      /PLAYER_MAX_HP_CURRENT = Math\.floor\(charBaseHp\(selectedChar, playerLevel\) \* potionHpMult\(\) \* allyHpMult\(\) \* skinHpMult\(\)\);/.test(html) &&
      /PLAYER_MAX_HP_CURRENT = Math\.floor\(PLAYER_MAX_HP_CURRENT \* potionHpMult\(\) \* allyHpMult\(\) \* skinHpMult\(\)\)/.test(html) &&
      /skinMaxHpMult|fighterSkinHpMult/.test(html) === false);
    check(file + ': the skin screen says the skins are universal',
      /Every skin works on every character\./.test(html) &&
      /every character<\/div>/.test(html));

    // ---- mobile drag sticks -------------------------------------------------
    check(file + ': punch and kick are drag sticks on the phone',
      /id="mobBtnAtk" class="mob-stick"/.test(html) &&
      /id="mobBtnKick" class="mob-stick"/.test(html) &&
      /mobStick\('mobBtnAtk', mobPunch\)/.test(html) &&
      /mobStick\('mobBtnKick', mobKick\)/.test(html) &&
      /function mobStick\(id, fire\)/.test(html));
    // The stick is an AIM, not just a side: the drag moves the aim point that every
    // aim-based attack already fires at, and the aiming arm follows that point.
    check(file + ': the stick drags the arm and the shot follows it',
      /let mobAim = \{ x: 1, y: 0 \}, mobAimTimer = 0/.test(html) &&
      /function setMobAim\(dx, dy\)/.test(html) &&
      /mouseX = Math\.max\(20, Math\.min\(CW - 20, stick\.x \+ mobAim\.x \* MOB_AIM_REACH\)\)/.test(html) &&
      /mouseY = Math\.max\(10, Math\.min\(CH - 10, \(stick\.y - 40\) \+ mobAim\.y \* MOB_AIM_REACH\)\)/.test(html) &&
      /setMobAim\(dx, dy\);/.test(html) &&
      /updateMobAim\(\);/.test(html) &&
      /if \(mobAimHeld > 0\) \{ mobAimTimer = MOB_AIM_HOLD; applyMobAim\(\); return; \}/.test(html) &&
      /mobAimHeld = Math\.max\(0, mobAimHeld - 1\);/.test(html) &&
      /if \(state === 'shoot' \|\| state === 'dash' \|\| mobAimTimer > 0\)/.test(html) &&
      /ctx\.lineTo\(x \+ mobAim\.x \* 72, armY \+ mobAim\.y \* 72\)/.test(html));
    check(file + ': the stick drags a knob and aims your facing',
      /var knob = el\.querySelector\('\.mob-knob'\)/.test(html) &&
      /knob\.style\.transform = 'translate\('/.test(html) &&
      /if \(Math\.abs\(dx\) > MOB_STICK_DEADZONE\) stick\.facing = dx > 0 \? 1 : -1;/.test(html) &&
      /el\.addEventListener\('pointermove'/.test(html) &&
      /el\.setPointerCapture\(e\.pointerId\)/.test(html));
    // Pressing fires at once, dragging aims, and holding keeps firing — so the stick
    // both shoots on press and keeps shooting while it is dragged around.
    check(file + ': pause and shop moved to the left thumb side',
      /style="left:max\(10px, env\(safe-area-inset-left\)\); top:52px;">\s*<button id="mobBtnPause"/.test(html) &&
      /<!-- Pause \+ shop sit on the LEFT[\s\S]{0,300}id="mobBtnPause"/.test(html) &&
      /style="right:max\(10px, env\(safe-area-inset-right\)\); top:52px;"/.test(html) === false);
    check(file + ': the menu scrolls on a phone instead of clipping its buttons',
      /#menuScreen \{ overflow-y: auto; -webkit-overflow-scrolling: touch; overscroll-behavior: contain; \}/.test(html) &&
      /@media \(max-width: 760px\) \{\s*#menuScreen \{ justify-content: flex-start; padding: 10px 0 26px; \}/.test(html));
    check(file + ': pressing and dragging fires, and holding keeps firing',
      num(/MOB_STICK_REPEAT_MS = (\d+)/) === 110 &&
      /\/\/ DRAGGING IS ATTACKING[\s\S]{0,400}fire\(\);/.test(html) &&
      /repeatId = setInterval\(repeatFire, MOB_STICK_REPEAT_MS\);/.test(html) &&
      /function stopRepeat\(\) \{ if \(repeatId\) \{ clearInterval\(repeatId\); repeatId = null; \} \}/.test(html) &&
      /function release\(e\)[\s\S]{0,260}stopRepeat\(\)/.test(html),
      'repeat=' + num(/MOB_STICK_REPEAT_MS = (\d+)/));
    // Soldier campaign story: the Gun Friend is killed by the Ancient Colossal in
    // level 10, so levels 10-15 deploy no ally; level 15 is a week without food or
    // water and the ending is the soldier dying once the Amethyst is down.
    check(file + ': level 10 kills the Gun Friend, and gone is his ally from there on',
      /var SOLDIER_FRIEND_DEATH_CUTSCENE = \[/.test(html) &&
      /name: 'Level 10: The Giant Gunner',\s*cutscene: SOLDIER_FRIEND_DEATH_CUTSCENE,/.test(html) &&
      /SOLDIER_FRIEND_DEATH_CUTSCENE = \[[\s\S]{0,1600}speaker: 'Ancient Colossal'/.test(html) &&
      /SOLDIER_FRIEND_DEATH_CUTSCENE = \[[\s\S]{0,1600}stone fist comes down on your Gun Friend/.test(html) &&
      (html.match(/gunFriend: true/g) || []).length === 4 &&
      (html.match(/gunFriend: false/g) || []).length === 6,
      'true=' + (html.match(/gunFriend: true/g) || []).length + ' false=' + (html.match(/gunFriend: false/g) || []).length);
    check(file + ': level 15 is a week of no food and no drink',
      /name: 'Level 15: The Amethyst',\s*cutscene: SOLDIER_FINAL_INTRO_CUTSCENE,/.test(html) &&
      /A week has passed since the Ancient Colossal took your Gun Friend/.test(html) &&
      /A week of fighting\. No food\. No drink\./.test(html));
    check(file + ': the soldier says Finally and does not get up',
      /\{ speaker: 'Soldier', color: '#4ade80', text: 'Finally\.', portrait: 'soldier' \}/.test(html) &&
      /lies down on the field, and he does not get up again/.test(html) &&
      /speaker: 'Narrator', color: '#22d3ee', text: 'A little further on, his Gun Friend is waiting for him\.'/.test(html));
    check(file + ': both new scenes are painted, not just spoken',
      /\} else if \(cutsceneData === SOLDIER_FRIEND_DEATH_CUTSCENE\) \{/.test(html) &&
      /Ancient Colossal — a mountain of old stone and moss/.test(html) &&
      /var solX = cw \* 0\.34, lie = sidx >= 3;/.test(html) &&
      /His friend's grave: a rifle in the dirt/.test(html));
    // The Hollow's beam is no longer a free toggle: 7s of laser, then 7s of cooldown,
    // and cutting it short costs the same cooldown as letting it run out.
    check(file + ': the sky laser burns for 7s then cools down for 7s',
      num(/HOLLOW_LASER_BURN = (\d+)/) === 420 &&
      num(/HOLLOW_LASER_COOLDOWN = (\d+)/) === 420 &&
      /hollowLaser\.burn = HOLLOW_LASER_BURN;/.test(html) &&
      /hollowLaser\.burn--;[\s\S]{0,120}endHollowLaser\('🔆 SKY LASER SPENT'\)/.test(html) &&
      /hollowLaser\.cool = HOLLOW_LASER_COOLDOWN;/.test(html) &&
      /if \(hollowLaser\.cool > 0\) \{[\s\S]{0,140}return;/.test(html) &&
      /Math\.ceil\(hollowLaser\.cool \/ 60\)/.test(html) &&
      /SKY LASER READY/.test(html),
      'burn=' + num(/HOLLOW_LASER_BURN = (\d+)/) + ' cool=' + num(/HOLLOW_LASER_COOLDOWN = (\d+)/));

    // ---- 151 achievements + the saved record -------------------------------
    // Counted off the source so the total can never drift from the copy that says 151.
    var achTiers = (html.match(/goals: \[([^\]]+)\]/g) || []).map(function (g) {
      return g.replace(/[^,]/g, '').length + 1; // commas + 1 = number of tiers
    });
    var achSum = achTiers.reduce(function (a, b) { return a + b; }, 0);
    check(file + ': there are exactly 151 achievements',
      achSum === 151 &&
      achTiers.length === 17 &&
      /var ACH_TOTAL = ACHIEVEMENTS\.length;/.test(html) &&
      /var ACH_TRACKS = \[/.test(html) &&
      /ACHIEVEMENTS\.push\(\{/.test(html),
      'tiers=' + achTiers.length + ' total=' + achSum);
    // ---- the 50 wave badges (40 any-mode + 10 death) ------------------------
    check(file + ': 50 wave achievements, 10 of them death mode',
      /\{ key: 'waves', icon: '🌊', what: 'Reach', unit: 'waves',/.test(html) &&
      /\{ key: 'deathWaves', icon: '☠️', what: 'Survive', unit: 'death waves',/.test(html) &&
      (function () {
        // 40 any-mode wave tiers + 10 death tiers = the 50 the request asked for.
        var tr = /\{ key: 'waves'[\s\S]{0,900}?goals: \[([^\]]+)\]/.exec(html);
        var dt = /\{ key: 'deathWaves'[\s\S]{0,600}?goals: \[([^\]]+)\]/.exec(html);
        var wn = tr ? tr[1].split(',').length : 0;
        var dn = dt ? dt[1].split(',').length : 0;
        return wn === 40 && dn === 10;
      })() &&
      // and the wave-50 death badge is the big one on the board
      /big: t\.key === 'deathWaves' && g === 50,/.test(html) &&
      /var big = !!a\.big;/.test(html) &&
      /text-2xl/.test(html) &&
      /The wave-50 DEATH badge is the biggest on the board, so it gets a big tile\./.test(html));
    check(file + ': the wave ladder counts in every mode, not just death',
      /function lifeMax\(key, n\) \{/.test(html) &&
      /lifeMax\('bestWave', wave\);/.test(html) &&
      /waves: lifeGet\('bestWave'\),/.test(html) &&
      /deathWaves: deathBest/.test(html));
    check(file + ': achievements are recorded, not just shown',
      /var ACH_KEY = 'sm_ach_unlocked';/.test(html) &&
      /achRecord\[a\.id\] = Date\.now\(\);/.test(html) &&
      /localStorage\.setItem\(ACH_KEY, JSON\.stringify\(achRecord\)\)/.test(html) &&
      /when\.toLocaleDateString\(\)/.test(html) &&
      /if \(time % 30 === 0\) checkAchievements\(true\);/.test(html) &&
      /lifeBump\('bosses'\)/.test(html));
    check(file + ': the record screen filters all / unlocked / locked',
      /id="achList"/.test(html) &&
      /data-achfilter="all"/.test(html) &&
      /data-achfilter="unlocked"/.test(html) &&
      /data-achfilter="locked"/.test(html) &&
      /function setAchFilter\(f\)/.test(html) &&
      /function renderAchievements\(\)/.test(html) &&
      /btn\.addEventListener\('click', function \(\) \{ setAchFilter\(btn\.getAttribute\('data-achfilter'\)\); \}\)/.test(html));

    // ---- Adapt trait -------------------------------------------------------
    check(file + ': Adapt is a mythic trait worth x7.5 damage',
      /\{ id: 'adapt',\s+name: 'Adapt',\s+emoji: '🧬',\s+rarity: 'mythic',\s+weight: 0\.25,\s+mult: 7\.5,/.test(html) &&
      /id: 'adapt',[\s\S]{0,140}rarity: 'mythic'/.test(html) &&
      /mythic:    \{ label: 'Mythic',/.test(html));

    // ---- Multiverse map + its song -----------------------------------------
    check(file + ': the multiverse map exists and is painted',
      /if \(activeBg === 'multiverse'\) \{/.test(html) &&
      /Perspective grid floor/.test(html) &&
      /Ringed planet/.test(html) &&
      /id="bgSetMultiverse"/.test(html) &&
      /bgMultiBtn\.addEventListener\('click', function\(\) \{ selectBg\('multiverse'\); \}\)/.test(html) &&
      /cheese: 'bgSetCheese', multiverse: 'bgSetMultiverse'/.test(html));
    check(file + ': the multiverse map brings a banger of its own',
      /function multiverseBar\(ac, dest, t0, bar, step\)/.test(html) &&
      num(/multiverse: \{ bpm: (\d+)/) === 140 &&
      num(/multiverse: \{ bpm: \d+, vol: 0\.(\d+)/) >= 30 &&
      /case 'multiverse': return 'multiverse';/.test(html) &&
      /\{ id: 'multiverse',\s+name: 'Multiverse Collapse'/.test(html) &&
      /if \(s % 4 === 0\) _mKick\(ac, dest, t, 0\.72\);/.test(html));

    // ---- one button per family of screens ----------------------------------
    check(file + ': rank, music, map and skin live behind ONE Customize button',
      /id="customizeBtn"/.test(html) &&
      /id="customizeScreen"/.test(html) &&
      /data-custo="skin"/.test(html) &&
      /data-custo="music"/.test(html) &&
      /data-custo="bg"/.test(html) &&
      /data-custo="rank"/.test(html) &&
      /function openCustomizeTab\(tab\)/.test(html) &&
      /function backToCustomize\(\)/.test(html) &&
      /document\.getElementById\('skinClose'\)\.addEventListener\('click', function\(\) \{ backToCustomize\(\); \}\)/.test(html) &&
      /document\.getElementById\('musicClose'\)\.addEventListener\('click', function\(\) \{ backToCustomize\(\); \}\)/.test(html) &&
      // Rank closes back to Customize when opened from the hub, and to the menu when the
      // menu's own RANKS button opened it.
      /getElementById\('rankClose'\)\.addEventListener\('click', function\(\) \{\n      \/\/ Opened from the menu/.test(html) &&
      /\} else backToCustomize\(\);/.test(html) &&
      // the single old buttons are gone
      /id="skinBtn"/.test(html) === false &&
      /id="musicBtn"/.test(html) === false &&
      /id="rankListBtn"/.test(html) === false);
    check(file + ': the Background grid is hosted by the Map tab',
      /id="bgGridHost"/.test(html) &&
      /function moveBgGrid\(\) \{\s*var host = document\.getElementById\('bgGridHost'\);/.test(html) &&
      /var block = document\.getElementById\('bgBlock'\);/.test(html) &&
      /if \(host && block && block\.parentNode !== host\) host\.appendChild\(block\);/.test(html));
    check(file + ': Daily and Taoist quests share one Quests button with tabs',
      /id="questsBtn"/.test(html) &&
      /id="questScreen"/.test(html) &&
      /data-quest="daily"/.test(html) &&
      /data-quest="taoist"/.test(html) &&
      /function openQuestsTab\(tab\)/.test(html) &&
      /function backToQuests\(\)/.test(html) &&
      /document\.getElementById\('dailyQuestClose'\)\.addEventListener\('click', function\(\) \{ backToQuests\(\); \}\)/.test(html) &&
      /document\.getElementById\('taoistQuestClose'\)\.addEventListener\('click', function\(\) \{ backToQuests\(\); \}\)/.test(html) &&
      /id="dailyQuestBtn"/.test(html) === false &&
      /id="taoistQuestBtn"/.test(html) === false);

    // ---- INSANE rework -----------------------------------------------------
    check(file + ': insane spawns 5 x 100 HP dummies every 5s',
      num(/BIG_DUMMY_HP = (\d+)/) === 100 &&
      num(/INSANE_BIG_COUNT = (\d+)/) === 5 &&
      num(/INSANE_BIG_INTERVAL = (\d+)/) === 300 &&
      /for \(var bi = 0; bi < INSANE_BIG_COUNT; bi\+\+\)/.test(html) &&
      /var nd = createDummy\(bx, \{ big: true, hp: BIG_DUMMY_HP, speed: BIG_DUMMY_SPD \}\);/.test(html) &&
      // The advertised 100 HP is enforced after createDummy, which would otherwise apply
      // the mode's 1.5x and make the wave 150 HP.
      /nd\.hp = nd\.maxHp = BIG_DUMMY_HP;/.test(html) &&
      /dummies\.push\(nd\);/.test(html),
      'hp=' + num(/BIG_DUMMY_HP = (\d+)/) + ' count=' + num(/INSANE_BIG_COUNT = (\d+)/));
    check(file + ': insane fields the 3 boss-rush heavyweights together',
      num(/INSANE_TRIO_INTERVAL = (\d+)/) === 3600 &&
      /function spawnInsaneTrio\(\)/.test(html) &&
      /type: 'giant'/.test(html) &&
      /type: 'colossal', animTime: 0, vy: 0, dmgReduction: COLOSSAL_RESIST/.test(html) &&
      /type: 'amethyst', animTime: 0, vy: 0, state: 'chase', dmgReduction: AMETHYST_RESIST/.test(html) &&
      /if \(insaneTrioTimer >= INSANE_TRIO_INTERVAL\) \{ insaneTrioTimer = 0; spawnInsaneTrio\(\); \}/.test(html) &&
      /3 STRONG BOSSES — BOSS RUSH TRIO/.test(html) &&
      /spawnInsaneGiant\(\)/.test(html) === false);

    // ---- redeem code: the owner's big payout --------------------------------
    check(file + ': code 2212022019.192010 pays 30,000 points and 1,000 boss points',
      /'2212022019\.192010': \{ points: 30000, bossPts: 1000 \}/.test(html) &&
      // the input is upper-cased first, and the code is digits + a dot so it survives that
      /var code = \(val \|\| ''\)\.trim\(\)\.toUpperCase\(\);/.test(html) &&
            /grantPoints\(reward\.points\); bossPoints \+= reward\.bossPts; savePoints\(\);/ .test(html));

    // ---- admin code list: load the exact spelling so a code can't be mistyped ------
    check(file + ': every admin code row loads its exact spelling into the redeem box',
      /function fillCodeFromList\(code\)/.test(html) &&
      /data-code="/.test(html) &&
      /input\.value = code;/.test(html) &&
      /closest\('\[data-code\]'\)/.test(html) &&
      /fillCodeFromList\(row\.getAttribute\('data-code'\)\)/.test(html));
    check(file + ': the admin list marks which codes are already redeemed',
      /var spent = usedCodes\.indexOf\(k\) !== -1;/.test(html) &&
      /\u2714 redeemed/.test(html) &&
      /if \(adminOn\) renderCodeList\(\);/.test(html));
    check(file + ': the redeem box ignores spaces and quotes from a paste',
      html.indexOf("code.replace(/[\\s") !== -1 &&
      html.indexOf(".trim().toUpperCase();") !== -1);

    // ---- phone jump button ------------------------------------------------
    var dpadAt = html.indexOf('id="dpadArea"');
    var actAt = html.indexOf('id="actionArea"');
    check(file + ': the phone JUMP button moved to the right thumb',
      actAt > dpadAt &&
      /id="dpadJump"/.test(html.slice(actAt, actAt + 400)) &&
      /dpadJump/.test(html.slice(dpadAt, actAt)) === false &&
      /\.mob-jump \{ width: 150px; height: 44px;/.test(html));
  });
}

// --- ULTRA: the purple gear-halo character ----------------------------------
{
  console.log('\n===== Ultra =====');
  ['index.html', 'index.standalone.html'].forEach((file) => {
    const html = fs.readFileSync(path.join(ROOT, file), 'utf8');
    const num = (re) => { const m = html.match(re); return m ? Number(m[1]) : NaN; };

    check(file + ': Ultra is a buyable character card',
      /id="charUltra"/.test(html) &&
      /onclick="buyChar\('ultra'\)"/.test(html) &&
      /let boughtUltra = localStorage\.getItem\('sm_boughtUltra'\) === 'true';/.test(html) &&
      /if \(c === 'ultra'\) return boughtUltra;/.test(html) &&
      /c === 'ultra' && ultraUnlocked\(\) && totalPoints >= ULTRA_COST && bossPoints >= ULTRA_BOSS_COST/.test(html) &&
      /var ulEl = document\.getElementById\('charUltra'\);\n      if \(ulEl\) ulEl\.classList\.toggle\('selected', c === 'ultra'\);/.test(html));

    check(file + ': he costs 5,000 points and 10 boss points, and is kept forever',
      num(/var ULTRA_COST = (\d+)/) === 5000 &&
      num(/ULTRA_BOSS_COST = (\d+)/) === 10 &&
      /totalPoints -= ULTRA_COST; bossPoints -= ULTRA_BOSS_COST;/.test(html) &&
      // A five-round rental would silently delete a 5,000 point character.
      /if \(c === 'ultra'\) return; \/\/ bought outright, never burns out/.test(html) &&
      !/if \(c === 'ultra'\) \{ boughtUltra = false;/.test(html));

    check(file + ': the Fifty badge and a cleared Fighter Lv 11 are required to buy him',
      /function ultraHasFifty\(\)/.test(html) &&
      /a\['deathWaves:50'\]/.test(html) &&
      /\(l\.deathWaves \|\| 0\) >= 50/.test(html) &&
      /function ultraBeatLv11\(\) \{ return localStorage\.getItem\('sm_fighterLv11Down'\) === '1'; \}/.test(html) &&
      /function ultraUnlocked\(\) \{ return ultraHasFifty\(\) && ultraBeatLv11\(\); \}/.test(html) &&
      // Winning the last level is what stamps it, since progress clamps at 11 either way.
      /try \{ localStorage\.setItem\('sm_fighterLv11Down', '1'\); \} catch \(e\) \{\}/.test(html) &&
      /if \(!ultraHasFifty\(\)\) ulMiss\.push\('🏅 THE FIFTY'\);/.test(html) &&
      /if \(!ultraBeatLv11\(\)\) ulMiss\.push\('📖 FIGHTER LV 11'\);/.test(html));

    check(file + ': 520 HP, and fullReset knows about him',
      num(/ULTRA_HP = (\d+)/) === 520 &&
      /PLAYER_MAX_HP_CURRENT = Math\.floor\(charBaseHp\(selectedChar, playerLevel\) \* potionHpMult\(\) \* allyHpMult\(\) \* skinHpMult\(\)\);/.test(html) &&
      /case 'ultra': return ULTRA_HP;/.test(html));

    check(file + ': punch 26, blast 30, pulse 38 with +5% per use capped at +50%',
      num(/ULTRA_PUNCH_DMG = (\d+)/) === 26 &&
      num(/ULTRA_BLAST_DMG = (\d+)/) === 30 &&
      num(/ULTRA_PULSE_DMG = (\d+)/) === 38 &&
      /const ULTRA_PULSE_STEP = 0\.05, ULTRA_PULSE_MAX_USES = 10;/.test(html) &&
      /return 1 \+ Math\.min\(ULTRA_PULSE_MAX_USES, ultraPulseUses\) \* ULTRA_PULSE_STEP;/.test(html) &&
      /ultraPulseUses = Math\.min\(ULTRA_PULSE_MAX_USES, ultraPulseUses \+ 1\);/.test(html));

    check(file + ': sky laser ticks 1 damage every 0.083s for 10s',
      num(/ULTRA_LASER_DMG = (\d+)/) === 1 &&
      num(/ULTRA_LASER_DUR = (\d+)/) === 600 &&
      /if \(ultraLaser\.tick % ULTRA_LASER_TICK === 0\) \{/.test(html) &&
      /ultraHitRadius\(ultraLaser\.x, 46, ULTRA_LASER_DMG, 'laser'\)/.test(html) &&
      num(/ULTRA_LASER_TICK = (\d+)/) === 5);

    check(file + ': super slam is 56 + stun, super dash is 44 + a shockwave',
      num(/ULTRA_SLAM_DMG = (\d+)/) === 56 &&
      /ultraStunAround\(stick\.x, ULTRA_SLAM_RADIUS\);/.test(html) &&
      num(/ULTRA_DASH_DMG = (\d+)/) === 44 &&
      /ultraHitRadius\(\(fromX \+ toX\) \/ 2, Math\.abs\(toX - fromX\) \/ 2 \+ 45, ULTRA_DASH_DMG, 'dash'\);/.test(html) &&
      /ultraHitRadius\(stick\.x, ULTRA_WAVE_RADIUS, ULTRA_WAVE_DMG, 'wave'\);/.test(html) &&
      // A boss can be stunned too, not just the small stuff.
      /if \(boss\.stunTimer > 0\) \{ boss\.stunTimer--;/.test(html));

    check(file + ': heaven time strike is 50/0.5s for 5s then a 70% supernova',
      num(/ULTRA_ULT_TICK_DMG = (\d+)/) === 50 &&
      num(/ULTRA_ULT_DUR = (\d+)/) === 300 &&
      num(/ULTRA_ULT_NOVA_PCT = ([0-9.]+)/) === 0.7 &&
      /ultraHitAll\(ULTRA_ULT_TICK_DMG, 'ult'\);/.test(html) &&
      // Percentage of each enemy's OWN max HP, bosses included.
      /function ultraHitAllPct\(pct\)/.test(html) &&
      /Math\.round\(\(t\.maxHp \|\| t\.hp \|\| 1\) \* pct\)/.test(html) &&
      /if \(boss && boss\.alive\) dealDamageToBoss\(pctOf\(boss\), 'nova'\);/.test(html));

    check(file + ': 28% damage reduction, extra speed, and a 14% heal every 12s',
      num(/ULTRA_TAKEN_MULT = ([0-9.]+)/) === 0.72 &&
      /if \(selectedChar === 'ultra'\) dmg = Math\.max\(1, Math\.floor\(dmg \* ULTRA_TAKEN_MULT\)\);/.test(html) &&
      /if \(selectedChar === 'ultra'\) spdMult \*= ULTRA_SPEED_MULT;/.test(html) &&
      num(/ULTRA_HEAL_EVERY = (\d+)/) === 720 &&
      num(/ULTRA_HEAL_PCT = ([0-9.]+)/) === 0.14);

    check(file + ': purple gear halo behind him and a purple star eye',
      /ULTRA: the purple gear halo sits BEHIND him/.test(html) &&
      /Purple star eye — five points, turning slowly/.test(html) &&
      /ctx\.strokeStyle = 'rgba\(192,132,252,0\.5\)'; ctx\.lineWidth = 3;/.test(html) &&
      /fillStyle = '#c084fc'/.test(html));

    check(file + ': every input path reaches his abilities',
      /} else if \(selectedChar === 'ultra'\) \{\n        if \(e\.key === '1'\) performUltraLaser\(\);/.test(html) &&
      /if \(e\.button === 2\) performUltraBlast\(\); else performUltraPunch\(\);/.test(html) &&
      /else if \(selectedChar === 'ultra'\) performUltraPulse\(\);/.test(html) &&
      /ultBtn3\.addEventListener\('click', \(e\) => \{ e\.stopPropagation\(\); selectedChar === 'ultra' \? performUltraUlt\(\)/.test(html) &&
      /updateKnightAbilities\(\); updateHyperAbilities\(\); updateUltraAbilities\(\);/.test(html));

    // Every ability has to look like something, not just deal a number: each one pushes at
    // least two of the bespoke effect types the renderer now understands.
    // The effect pass used to sit in updateHyperAbilities(), which runs before the frame is
    // painted — every Ultra visual was drawn underneath the background and never seen.
    const hyperUpdateBody = html.slice(html.indexOf('function updateHyperAbilities()'), html.indexOf('function updateUltraAbilities()'));
    check(file + ': the effect pass draws with the scene, not inside an update function',
      hyperUpdateBody.length > 0 &&
      hyperUpdateBody.indexOf('Ultra effects') === -1 &&
      /Ultra effects: the orbiting[\s\S]{0,14000}drawHollowLaser\(\); drawStickman\(\);/.test(html));

    check(file + ': every ability is visually dressed',
      // The renderer knows all eight effect shapes.
      /f\.type === 'crescent'/.test(html) &&
      /f\.type === 'burst'/.test(html) &&
      /f\.type === 'gear'/.test(html) &&
      /f\.type === 'flash'/.test(html) &&
      /f\.type === 'pillar'/.test(html) &&
      /f\.type === 'crack'/.test(html) &&
      // Punch: crescent + burst + flash.
      /ubPf > 0 \? -0.72 : Math\.PI - 0\.72, width: 5/.test(html) &&
      // Blast: a third ring, a cog imprint and a white core.
      /type: 'gear', count: 8, spin: 0, life: 22, maxLife: 22/.test(html) &&
      // Laser: targeting cog and a starlight column at cast.
      /type: 'pillar', width: 26, life: 22, maxLife: 22/.test(html) &&
      // Pulse: strobing triple wave keeps the stacking buff readable.
      /ULTRA_PULSE_RADIUS \* 1\.1, '#7c3aed', 'wave', 26/.test(html) &&
      // Slam: fractured floor plus a second wall of force.
      /type: 'crack', count: 9, life: 26, maxLife: 26/.test(html) &&
      // Dash: launch crescent and speed lines.
      /ultraDashDir > 0 \? Math\.PI - 0\.7 : -0\.7, width: 4/.test(html) &&
      // Ult: gears on the floor and overhead, plus a light column.
      /type: 'gear', count: 16, spin: 0, life: 40, maxLife: 40/.test(html) &&
      /type: 'gear', count: 14, spin: 0, life: 70, maxLife: 70/.test(html) &&
      // Live beam visuals while the 10s laser runs.
      /for \(var ubScanI = 0; ubScanI < 3; ubScanI\+\+\)/.test(html) &&
      // Time stop: clock hands and cracked-glass spokes.
      /var ubTsAng = -Math\.PI \/ 2 \+ \(1 - tsLeft\) \* Math\.PI \* 2;/.test(html) &&
      /for \(var ubSpokeI = 0; ubSpokeI < 10; ubSpokeI\+\+\)/.test(html));

    // Level-up used to guess base HP from a ternary chain that forgot Fighter and Ultra, so
    // both fell through to the 80 default and LOSING pool on level up (Ultra 450 → 89).
    const charBaseBody = html.slice(html.indexOf('function charBaseHp('), html.indexOf('function checkUltimateUnlock('));
    check(file + ': levelling up never shrinks a character\'s HP pool',
      charBaseBody.length > 0 &&
      /case 'ultra': return ULTRA_HP;/.test(charBaseBody) &&
      /case 'fighter': return 100;/.test(charBaseBody) &&
      /case 'soldier': return 110;/.test(charBaseBody) &&
      /case 'ninja': return \(NINJA_HP_BY_LEVEL\[level\] \|\| NINJA_HP\);/.test(charBaseBody) &&
      /PLAYER_MAX_HP_CURRENT = Math\.floor\(charBaseHp\(selectedChar, playerLevel\) \* \(1 \+ \(playerLevel - 1\) \* 0\.12\)\);/.test(html) &&
      // The old 80-HP fallback ternary is gone for good.
      !/=== 'hyper' \? HYPER_HP : 80;/.test(html));

    // The rest of the roster gets one ring and one spark burst — deliberately lighter than
    // Ultra's layered set — and the effect list renders for every character, not just him.
    check(file + ': the other characters get lighter ability flares',
      /function charFlare\(color, x, y, big\)/.test(html) &&
      (html.match(/charFlare\('/g) || []).length >= 24 &&
      /charFlare\('#f97316'\);/.test(html) &&
      /charFlare\('#ef4444', undefined, undefined, true\);/.test(html) &&
      // Only ONE burst per flare: no crescent/gear/pillar stack like Ultra's.
      /ultraFx\.push\(\{ x: cx, y: cy, r: 7, max: big \? 54 : 32, color: color, type: 'burst'/.test(html) &&
      /Ability effects are shared by the whole roster/.test(html));

    // The Slayer's F used to re-damage everything it overlapped on EVERY frame of the
    // projectile's 60-frame flight — roughly ten times its designed 9 x 5.
    check(file + ': wave projectiles hit each enemy once, so F is not a damage spam',
      /function phantomHitOnce\(cx, radius, dmg, source, hitList\)/.test(html) &&
      /if \(!obj \|\| hitList\.indexOf\(obj\) >= 0\) return;/.test(html) &&
      /phantomHitOnce\(p\.x, p\.range, p\.dmg, 'slash', p\.hits \|\| \(p\.hits = \[\]\)\);/.test(html) &&
      !/phantomHitAll\(p\.x, p\.range, p\.dmg, 'slash'\);/.test(html) &&
      // Nerfed on request: 7 waves x 3 = 21 per enemy per cast (was 9 x 5 = 45).
      num(/SLAYER_MULTI_SLASH_DMG = (\d+)/) === 2 &&
      num(/SLAYER_MULTI_SLASH_HITS = (\d+)/) === 7 &&
      num(/SLAYER_MULTI_SLASH_CD = (\d+)/) === 540);

    check(file + ': levelling up also raises damage and speed',
      /const LV_DMG_PER_LEVEL = 0\.06, LV_SPEED_PER_LEVEL = 0\.015;/.test(html) &&
      /function lvDmgMult\(\) \{ return 1 \+ Math\.max\(0, playerLevel - 1\) \* LV_DMG_PER_LEVEL; \}/.test(html) &&
      /function lvSpeedMult\(\) \{ return 1 \+ Math\.max\(0, playerLevel - 1\) \* LV_SPEED_PER_LEVEL; \}/.test(html) &&
      /spdMult \*= lvSpeedMult\(\);/.test(html) &&
      (html.match(/pickupDmgMult\(\) \* lvDmgMult\(\)/g) || []).length >= 6 &&
      /\+ Math\.round\(\(lvDmgMult\(\) - 1\) \* 100\) \+ '% DMG/.test(html));

    // The ult line is spoken at cast, and the sword now falls from the sky at the end.
    check(file + ': the Slayer speaks his line on cast and calls the sword from the sky',
      /showVoiceLine\('SLAYER', 'Sacred sword guarding realms!'\);\n      playSlayerUltVoice\(\);/.test(html) &&
      /const SLAYER_SKY_DROP_DUR = (\d+), SLAYER_SKY_HOVER = (\d+);/.test(html) &&
      /slayerSwordFall = \{ active: true, timer: SLAYER_SKY_DROP_DUR, x: markX, y: -150, vx: 0, vy: 0, rot: Math\.PI, rotSpd: 0, dropAt: SLAYER_SKY_DROP_DUR - SLAYER_SKY_HOVER \};/.test(html) &&
      /var skyHover = slayerSwordFall\.timer > \(slayerSwordFall\.dropAt \|\| 0\);/.test(html) &&
      /slayerSwordFall\.vy = Math\.min\(30, slayerSwordFall\.vy \+ 1\.5\);/.test(html) &&
      /slayerSwordFall\.y >= GROUND_Y - 200/.test(html) &&
      // The old throw-toward-the-mouse launch must be gone.
      !/vy: -15, rot: -0\.6, rotSpd: 0\.08/.test(html));

    check(file + ': Slayer blades are drawn and Ultra carries an energy aura',
      /type: 'crescent', spin: slDir > 0 \? -0\.7 : Math\.PI - 0\.7/.test(html) &&
      /type: 'crescent', spin: slayerLungeDir > 0 \? Math\.PI - 0\.8 : -0\.8/.test(html) &&
      /for \(var suI = 0; suI < 3; suI\+\+\) ultraFx\.push/.test(html) &&
      /Energy aura — he is always humming with power/.test(html) &&
      /var uaGrad = ctx\.createRadialGradient\(stick\.x, stick\.y - 32, 4, stick\.x, stick\.y - 32, 96\)/.test(html) &&
      /for \(var uaI = 0; uaI < 5; uaI\+\+\)/.test(html));

    // The brief is a comparison, so it is checked as one: every Ultra number against the
    // Slayer's same-slot number, read from the same file.
    const sl = {
      hp: num(/SLAYER_HP = (\d+)/),
      basic: num(/SLAYER_SLASH_DMG = (\d+)/), basicCD: num(/SLAYER_SLASH_CD = (\d+)/), basicR: num(/SLAYER_SLASH_RANGE = (\d+)/),
      slam: num(/SLAYER_BLADE_SLAM_DMG = (\d+)/), slamCD: num(/SLAYER_BLADE_SLAM_CD = (\d+)/), slamR: num(/SLAYER_BLADE_SLAM_RADIUS = (\d+)/),
      superSlash: num(/SLAYER_SUPER_SLASH_DMG = (\d+)/), superSlashCD: num(/SLAYER_SUPER_SLASH_CD = (\d+)/),
      multi: num(/SLAYER_MULTI_SLASH_DMG = (\d+)/) * num(/SLAYER_MULTI_SLASH_HITS = (\d+)/), multiCD: num(/SLAYER_MULTI_SLASH_CD = (\d+)/),
      tornado: num(/SLAYER_TORNADO_DMG = (\d+)/), tornadoCD: num(/SLAYER_TORNADO_CD = (\d+)/),
      lungeCD: num(/SLAYER_LUNGE_CD = (\d+)/), lungeDist: num(/SLAYER_LUNGE_DIST = (\d+)/),
      ult: num(/SLAYER_ULT_EXPLODE_DMG = (\d+)/)
    };
    const ul = {
      hp: num(/ULTRA_HP = (\d+)/),
      basic: num(/ULTRA_PUNCH_DMG = (\d+)/), basicCD: num(/ULTRA_PUNCH_CD = (\d+)/), basicR: num(/ULTRA_PUNCH_RANGE = (\d+)/),
      blast: num(/ULTRA_BLAST_DMG = (\d+)/), blastCD: num(/ULTRA_BLAST_CD = (\d+)/),
      slam: num(/ULTRA_SLAM_DMG = (\d+)/), slamCD: num(/ULTRA_SLAM_CD = (\d+)/), slamR: num(/ULTRA_SLAM_RADIUS = (\d+)/),
      dash: num(/ULTRA_DASH_DMG = (\d+)/), dashCD: num(/ULTRA_DASH_CD = (\d+)/), dashDist: num(/ULTRA_DASH_DIST = (\d+)/),
      laser: num(/ULTRA_LASER_DMG = (\d+)/) * (num(/ULTRA_LASER_DUR = (\d+)/) / num(/ULTRA_LASER_TICK = (\d+)/)), laserCD: num(/ULTRA_LASER_CD = (\d+)/),
      pulse: num(/ULTRA_PULSE_DMG = (\d+)/), pulseCD: num(/ULTRA_PULSE_CD = (\d+)/),
      ultTick: num(/ULTRA_ULT_TICK_DMG = (\d+)/) * (num(/ULTRA_ULT_DUR = (\d+)/) / num(/ULTRA_ULT_TICK = (\d+)/)),
      ultNova: num(/ULTRA_ULT_NOVA_PCT = ([0-9.]+)/)
    };
    // Damage done to a boss-scale target (the 1,200 HP Ancient Colossal) is the only fair
    // way to compare a flat nuke against a percentage one.
    const BOSS_HP = 1200, SMALL_BOSS_HP = 1000;
    const ultraOnBoss = ul.ultTick + Math.round(BOSS_HP * ul.ultNova);
    const ultraOnSmallBoss = ul.ultTick + Math.round(SMALL_BOSS_HP * ul.ultNova);
    const pairs = [
      ['HP', ul.hp, sl.hp],
      ['M1 damage', ul.basic, sl.basic], ['M1 reach', ul.basicR, sl.basicR], ['M1 cooldown (lower wins)', sl.basicCD, ul.basicCD],
      ['M2 blast vs lunge', ul.blast, 0], ['M2 cooldown (lower wins)', sl.lungeCD, ul.blastCD],
      ['1 laser total', ul.laser, sl.multi], ['1 cooldown (lower wins)', sl.multiCD, ul.laserCD],
      ['2 pulse', ul.pulse, sl.tornado], ['2 cooldown (lower wins)', sl.tornadoCD, ul.pulseCD],
      ['F slam', ul.slam, sl.slam], ['F cooldown (lower wins)', sl.slamCD, ul.slamCD], ['F radius', ul.slamR, sl.slamR],
      ['E dash', ul.dash, sl.superSlash], ['E cooldown (lower wins)', sl.superSlashCD, ul.dashCD], ['E distance', ul.dashDist, sl.lungeDist],
      ['3 ult on a 1200 HP boss', ultraOnBoss, sl.ult],
      ['3 ult on a 1000 HP boss', ultraOnSmallBoss, sl.ult]
    ];
    const worse = pairs.filter((p) => !(p[1] >= p[2])).map((p) => p[0] + ' ' + p[1] + ' < ' + p[2]);
    check(file + ': every ability beats the Slayer on damage, reach and cooldown', worse.length === 0, worse.join(', '));

    check(file + ': every third ultimate stops time for 7s, then a 65% supernova',
      num(/ULTRA_ULT_CASTS_FOR_STOP = (\d+)/) === 3 &&
      num(/ULTRA_TIME_STOP_DUR = (\d+)/) === 420 &&
      num(/ULTRA_TIME_STOP_NOVA_PCT = ([0-9.]+)/) === 0.65 &&
      // The cast counter still gates the freeze; effect lines may sit between them.
      /ultraUltCasts\+\+;(?:[^\n]*\n){0,12}\s*if \(ultraUltCasts >= ULTRA_ULT_CASTS_FOR_STOP\) \{/.test(html) &&
      /ultraUltCasts = 0;\n        ultraTimeStop = ULTRA_TIME_STOP_DUR;/.test(html) &&
      /if \(ultraTimeStop === 0\) \{\n          ultraHitAllPct\(ULTRA_TIME_STOP_NOVA_PCT\);/.test(html) &&
      // Enemies stop dead; the player and his own attacks keep running.
      /function ultraTimeFrozen\(\) \{ return ultraTimeStop > 0; \}/.test(html) &&
      /var frozen = ultraTimeFrozen\(\);\n      updateStickman\(\); if \(!frozen\) \{ updateNormalDummies\(\);/.test(html) &&
      /if \(ultraTimeStop > 0\) \{\n          \/\/ Time stop: a violet film/.test(html) &&
      /ultraUltCasts = 0; ultraTimeStop = 0;/.test(html));
  });
}

// --- TIME CHAINER: the fighter campaign's new final boss --------------------
{
  console.log('\n===== the Time Chainer (Fighter Lv 11) =====');
  ['index.html', 'index.standalone.html'].forEach((file) => {
    const html = fs.readFileSync(path.join(ROOT, file), 'utf8');
    const num = (re) => { const m = html.match(re); return m ? Number(m[1]) : NaN; };

    check(file + ': Lv 11 exists and the fighter campaign now runs to 11',
      /name: 'Level 11: The Time Chainer'/.test(html) &&
      /spawnTimeChainer: true/.test(html) &&
      /campaignMaxLevels = CAMPAIGN_LEVELS\.length;/.test(html) &&
      // Level 10 keeps its "THE END... or NOT?" cliffhanger instead of ending the campaign.
      /if \(campaignLevel === 10 && typeof POST_WIN_CUTSCENE !== 'undefined'\) \{/.test(html));

    check(file + ': he has 1250 HP and a 550 HP second phase',
      num(/TC_HP = (\d+)/) === 1250 &&
      num(/TC_PHASE2_HP = (\d+)/) === 550 &&
      // The admin Ban Hammer is the one hit allowed to skip the rewind.
      /if \(mb\.type === 'time_chainer' && mb\.phase === 1 && source !== 'ban'\) \{/.test(html) &&
      /mb\.phase = 2; mb\.hp = TC_PHASE2_HP; mb\.maxHp = TC_PHASE2_HP;/.test(html) &&
      /\/\/ PHASE TWO: he does not die, he rewinds/.test(html));

    check(file + ': the chains pin the player in place',
      /timeChainTimer = p2 \? TC_CHAIN2_FRAMES : TC_CHAIN_FRAMES;/.test(html) &&
      /if \(timeChainTimer > 0\) \{/.test(html) &&
      /timeChainTimer--;/.test(html) &&
      // Rooted inside updateStickman, so it beats keyboard and touch input alike.
      html.indexOf('if (timeChainTimer > 0) {') < html.indexOf('let targetVx = 0;'));

    check(file + ': sky blasts land for 30 and shock ticks for 16',
      num(/TC_BLAST_DMG = (\d+)/) === 30 &&
      num(/TC_ZAP_DMG = (\d+)/) === 16 &&
      /tcBlasts\.push\(\{ x: bx, life: TC_BLAST_WARN \+ 40, delay: TC_BLAST_WARN, hit: false \}\)/.test(html) &&
      /if \(Math\.abs\(stick\.x - b\.x\) < TC_BLAST_RADIUS\) damagePlayer\(TC_BLAST_DMG, '#fbbf24'\);/.test(html) &&
      // Blasts resolve even if he dies mid-cast, and his theme is still guarded.
      /updateTimeChainerBlasts\(\);/.test(html) &&
      /\/\/ His theme only lasts as long as he does/.test(html));

    check(file + ': he teleports, and electrifies the player on the tether',
      /case 'teleport': \{/.test(html) &&
      /case 'zap': \{/.test(html) &&
      /if \(mb\.cast > 6 && mb\.cast % every === 0\) \{/.test(html) &&
      // A fixed rotation means every move shows up instead of being left to chance.
      /var rot = mb\.atkCount % 4;/.test(html));

    check(file + ': he carries his own background music',
      /timechainer: \{ bpm: 132, vol: 0\.34, rain: false, bar: timeChainerBar \}/.test(html) &&
      /function timeChainerBar\(ac, dest, t0, bar, step\)/.test(html) &&
      /function startTimeChainerMusic\(\)/.test(html) &&
      /startThemeMusic\('timechainer'\)/.test(html) &&
      /function stopTimeChainerMusic\(\)/.test(html) &&
      // The track can never outlive the boss or the round.
      /if \(tcMusicOn && \(!miniBosses\.some\(function\(m\) \{ return m\.alive && m\.type === 'time_chainer'; \}\) \|\| gameState !== 'playing'\)\) stopTimeChainerMusic\(\);/.test(html));

    check(file + ': Hyper starts the final fight with a full ultimate',
      /if \(level >= 11\) \{\n        ultCharge = 100; ultReady = true;\n        ultBar\.style\.width = '100%'; ultBarText\.textContent = '100%';/.test(html));

    check(file + ': the fighter hands Lv 11 over to Hyper',
      /if \(level >= 11\) \{\n        selectedChar = 'hyper';/.test(html) &&
      /The power I emerge\.\.\. has already started\./.test(html) &&
      /\{ speaker: 'Hyper', color: '#c084fc', text: 'Your hour is up\. I will be taking it\.'/.test(html) &&
      // Hyper's real HP pool — fullReset used to fall through to 100 for him, and now
      // reads it from the per-character table instead of a ternary chain.
      /PLAYER_MAX_HP_CURRENT = Math\.floor\(charBaseHp\(selectedChar, playerLevel\) \* potionHpMult\(\) \* allyHpMult\(\) \* skinHpMult\(\)\);/.test(html) &&
      /case 'hyper': return HYPER_HP;/.test(html));

    check(file + ': the level is won only once he is truly broken',
      /if \(lv\.spawnTimeChainer\) \{/.test(html) &&
      /campaignSpecialTimers\['tc_spawned'\] && !tcAlive && campaignTimer > 120/.test(html) &&
      /\/\/ Breaking him for good frees anyone still chained\.\n        if \(mb\.type === 'time_chainer'\) \{ timeChainTimer = 0; \}/.test(html) &&
      /var TIME_CHAINER_WIN_CUTSCENE = \[/.test(html) &&
      /cutsceneData === TIME_CHAINER_WIN_CUTSCENE/.test(html));
  });
}

// --- Shadow Magic campaign (the Mage's origin) -------------------------------
// Five levels that have to be played as the mage: summoners, magicers, a big
// monster, grand summoners, and finally the teacher. Each rule is asserted on the
// shipped file so the level table cannot drift away from the spawn/AI code.
{
  console.log('\n===== shadow magic campaign =====');
  ['index.html', 'index.standalone.html'].forEach((file) => {
    const html = fs.readFileSync(path.join(ROOT, file), 'utf8');
    const block = /var SHADOW_CAMPAIGN_LEVELS = \[([\s\S]*?)\n    \];/.exec(html);
    const body = block ? block[1] : '';

    check(file + ': the Shadow Magic campaign has ten levels', !!block &&
      (body.match(/name: 'Level /g) || []).length === 10 &&
      /var shadowMaxLevels = SHADOW_CAMPAIGN_LEVELS\.length;/.test(html));

    // Lv 1 — 30s, a summoner every 5 seconds.
    check(file + ': Lv 1 is 30s of summoners every 5s',
      /Level 1: The First Rite[\s\S]*?duration: 1800[\s\S]*?type: 'summoner', interval: 300/.test(body));
    // Lv 2 — 30s, summoner + magicer.
    check(file + ': Lv 2 adds the magicer',
      /Level 2: Stolen Pages[\s\S]*?duration: 1800[\s\S]*?type: 'summoner', interval: 300 \}, \{ type: 'magicer', interval: 360/.test(body));
    // Lv 3 — 34s, magicer + big monster.
    check(file + ': Lv 3 is 34s of magicers and a big monster',
      /Level 3: The Big Monster[\s\S]*?duration: 2040[\s\S]*?type: 'big_monster', interval: 600/.test(body));
    // Lv 4 — magicers + summoners, and a big summoner every 10s (600 frames).
    check(file + ': Lv 4 sends a big summoner every 10s',
      /Level 4: The Grand Summoner[\s\S]*?duration: 2400[\s\S]*?type: 'big_summoner', interval: 600/.test(body));
    // Lv 5 — the Master Mage, won only when he is beaten.
    check(file + ': Lv 5 is the Master Mage and ends when he falls',
      /Level 5: The Master Mage[\s\S]*?spawnMasterMage: true, defeatMasterMage: true/.test(body));

    // Lv 6-10 — the potion tears a hole into the ninja's universe and he crosses it.
    check(file + ': Lv 6 is 45s of a dark ninja every 8s, played as the ninja',
      /Level 6: The Other Universe[\s\S]*?duration: 2700[\s\S]*?type: 'dark_ninja', interval: 480[\s\S]*?playAsNinja: true/.test(body) &&
      /if \(level >= 6\) selectedChar = 'ninja';/.test(html));
    check(file + ': Lv 7-9 send one, two and three dark ninja every 5s',
      /Level 7: The Red Rooftops[\s\S]*?duration: 2700[\s\S]*?type: 'dark_ninja', interval: 300/.test(body) &&
      /Level 8: Two Shadows[\s\S]*?type: 'dark_ninja_pair', interval: 300/.test(body) &&
      /Level 9: Three Shadows[\s\S]*?type: 'dark_ninja_trio', interval: 300/.test(body));
    check(file + ': Lv 10 is the Shadow Master — 650 HP, katana and kunai',
      /const SHADOW_MASTER_HP = 650/.test(html) &&
      /Level 10: The Shadow Master[\s\S]*?spawnShadowMaster: true, defeatShadowMaster: true/.test(body) &&
      /if \(lv\.defeatShadowMaster\) \{/.test(html) &&
      /SHADOW_MASTER_KATANA_DMG, '#a855f7'/.test(html) &&
      /SHADOW_MASTER_KUNAI_DMG, life: 160, alive: true, kunai: true/.test(html));
    check(file + ': the dark ninja squads spawn in groups of one, two and three',
      /sp\.type === 'dark_ninja_trio' \? 3 : sp\.type === 'dark_ninja_pair' \? 2 : 1/.test(html) &&
      /dummies\.push\(createDummy\(dnx, \{ hp: DARK_NINJA_HP[\s\S]{0,80}?isDarkNinja: true \}\)\)/.test(html));
    check(file + ': beating the Shadow Master frees him, and cheese recruits him',
      /var SHADOW_NINJA_JOIN_CUTSCENE = \[/.test(html) &&
      /is that cheese\?/.test(html) &&
      /cutsceneData === SHADOW_NINJA_JOIN_CUTSCENE/.test(html) &&
      /cutsceneData = SHADOW_NINJA_JOIN_CUTSCENE;/.test(html));

    check(file + ': Shadow story cutscenes match the mage haters and ninja haters story',
      /crowd of haters is waiting for him/.test(html) &&
      /The haters come back — more of them this time/.test(html) &&
      /The whole town hates the mage now/.test(html) &&
      /Every hater in town gathers in one place/.test(html) &&
      /One potion\. One door\. Another universe\./.test(html) &&
      /The townfolk are shouting at him — they think he is a monster/.test(html) &&
      /They call the ninja a monster again and again/.test(html) &&
      /You fight well, ninja\. Join me\./.test(html) &&
      /No\. I work alone\./.test(html) &&
      /The ninja takes the cheese and nods\./.test(html) &&
      /if \(campaignLevel === 5\) \{[\s\S]{0,500}?cutsceneData = SHADOW_WIN_CUTSCENE;/.test(html));

    check(file + ': Shadow cutscene scenes draw haters, ninja, potion and cheese',
      /var sIsPotion = cutsceneData === SHADOW_WIN_CUTSCENE;/.test(html) &&
      /var sIsJoin = cutsceneData === SHADOW_NINJA_JOIN_CUTSCENE;/.test(html) &&
      /cctx\.fillText\('BOO!', 650/.test(html) &&
      /cctx\.fillText\('GET OUT!', 520/.test(html) &&
      /cctx\.fillText\('MONSTER!', 130/.test(html) &&
      /sNinja\(640, sgY, Math\.sin\(t \* 0\.01\) \* 4, true\)/.test(html) &&
      /cctx\.fillText\('CHEESE', cheeseX - 34/.test(html) &&
      /cctx\.fillText\('DEAL!', 600/.test(html) &&
      /var popen = Math\.min\(1, \(Date\.now\(\) % 4000\) \/ 1400\);/.test(html));

    // Played as the mage, with the rite's own HP pool — held for the whole run
    // because charBaseHp() is what every round start and level-up reads.
    check(file + ': every Shadow level is played as the mage',
      /function launchShadowLevel\(level\) \{[\s\S]{0,600}?selectedChar = 'mage';/.test(html) &&
      /campaignMode && activeCampaignType === 'shadow' && c === 'mage'\) return SHADOW_MAGE_HP;/.test(html) &&
      /const SHADOW_MAGE_HP = 240;/.test(html));

    check(file + ': the four enemies are spawned by the levels',
      /sp\.type === 'magicer'/.test(html) && /sp\.type === 'big_monster'/.test(html) &&
      /sp\.type === 'big_summoner'/.test(html) && /sp\.type === 'summoner'/.test(html) &&
      /spawnMasterMage && !campaignSpecialTimers\['mm_spawned'\]/.test(html));

    check(file + ': the magicer casts magic bolts that hurt the player',
      (html.match(/if \(mb\.type === 'magicer'\)/g) || []).length >= 2 &&
      /bullets\.push\(\{ x: mb\.x, y: GROUND_Y - 52,[^}]*magic: true \}\);/.test(html) &&
      /if \(b\.magic\)/.test(html));

    check(file + ': the big monster hits hard and the big summoner calls minions',
      /damagePlayer\(BIG_MONSTER_DMG, '#65a30d'\)/.test(html) &&
      /mb\.attackCD = BIG_SUMMONER_CALL;[\s\S]{0,320}?dummies\.push\(createDummy/.test(html));

    // Master Mage: 900 HP, a fixed move rotation, and a half-health shadow form.
    check(file + ': the Master Mage has 900 HP and a shadow-form phase two',
      /const MASTER_MAGE_HP = 900, MASTER_MAGE_SPD = 0\.75;/.test(html) &&
      /function updateMasterMage\(mb, dist\)/.test(html) &&
      /mb\.phase === 1 && mb\.hp <= mb\.maxHp \* 0\.5/.test(html) &&
      /SHADOW FORM/.test(html) &&
      /if \(mb\.type === 'master_mage'\)/.test(html));

    check(file + ': he casts volleys, sigils, teleports and summons',
      /'castOrbs'/.test(html) && /'castRunes'/.test(html) && /'teleport'/.test(html) && /'summon'/.test(html) &&
      /masterRunes\.push\(\{/.test(html) &&
      /damagePlayer\(MASTER_MAGE_RUNE_DMG, '#a855f7'\)/.test(html) &&
      /SIGIL!/.test(html));

    // The win path must ask the active campaign for its level, not the Fighter's table.
    check(file + ': the Master Mage is a real win condition of his level',
      /function campaignLvDef\(\)/.test(html) &&
      /if \(lv\.defeatMasterMage\) \{[\s\S]{0,260}?campaignWinLevel\(\);/.test(html) &&
      (html.match(/campaignLvDef\(\)/g) || []).length >= 4);

    // Menu: a third campaign card with its own level grid and saved progress.
    check(file + ': the campaign menu offers Shadow Magic with saved progress',
      /id="campShadow"/.test(html) && /id="shadowLevelSelect"/.test(html) &&
      /id="campShadowProgress"/.test(html) &&
      /function buildShadowLevelButtons\(\)/.test(html) &&
      /function startShadowCutscene\(levelIdx\)/.test(html) &&
      /localStorage\.setItem\('sm_campaignShadow', shadowProgress\)/.test(html) &&
      /var shadowProgress = parseInt\(localStorage\.getItem\('sm_campaignShadow'\) \|\| '1'\);/.test(html));

    check(file + ': the Shadow campaign has its own cutscene scene and ending',
      /if \(activeCampaignType === 'shadow'\) \{\n        \/\/ ---- Shadow Magic cutscenes/.test(html) &&
      /var SHADOW_WIN_CUTSCENE = \[/.test(html) &&
      /cutsceneData === SHADOW_WIN_CUTSCENE/.test(html));
  });
}

// --- the lion dance must never stall ------------------------------------------
{
  console.log('\n===== lion dance movement =====');
  ['index.html', 'index.standalone.html'].forEach((file) => {
    const html = fs.readFileSync(path.join(ROOT, file), 'utf8');

    // The arena clamps x to 90..CW-90 at the end of every update, so a slide has to end
    // inside those bounds. It used to test 54, which the clamp made unreachable: the lion
    // reached the wall and swept into it for the rest of the round.
    check(file + ': the lion\'s slide ends at the arena wall, not past it',
      /if \(mb\.x <= 94 \|\| mb\.x >= CW - 94 \|\| mb\.cast >= 80\) \{ mb\.state = 'rise'/.test(html) &&
      /mb\.cast >= \(p2 \? 26 : 34\) \|\| mb\.x <= 94 \|\| mb\.x >= CW - 94/.test(html) &&
      !/mb\.x < 54 \|\| mb\.x > CW - 54/.test(html) &&
      !/mb\.x < 60 \|\| mb\.x > CW - 60/.test(html));

    check(file + ': no lion move can hold the fight silent forever',
      /if \(mb\.state !== 'hover' && mb\.cast > 260\) \{/.test(html) &&
      /mb\.state = 'rise'; mb\.cast = 0; mb\.attackCD = p2 \? 38 : 58;/.test(html));

    check(file + ': the lion fight is always taken at max level',
      /function maxOutPlayerForLion\(\)/.test(html) &&
      /playerLevel = MAX_LEVEL;/.test(html) &&
      /function spawnLionDance\(\) \{\s+maxOutPlayerForLion\(\);/.test(html));

    check(file + ': the lion hits hard and pays a secret boss\'s reward',
      /damagePlayer\(30, '#fbbf24'\)/.test(html) &&
      /damagePlayer\(26, '#fda4af'\)/.test(html) &&
      /damagePlayer\(24, '#f9a8d4'\)/.test(html) &&
      /bossPoints \+= 50; grantPoints\(10000, true\); addCandy\(60\); savePoints\(\);/.test(html) &&
      /superIceCosmo \+= 5; saveIceCosmo\(\);/.test(html) &&
      /grantShards\(15\);/.test(html));
  });
}

// --- shards, the potion lab and character buffs -------------------------------
{
  console.log('\n===== shard quest / potion lab =====');
  ['index.html', 'index.standalone.html'].forEach((file) => {
    const html = fs.readFileSync(path.join(ROOT, file), 'utf8');

    check(file + ': the quest hub has a shard tab with its own screen',
      /id="shardQuestScreen"/.test(html) && /data-quest="shard"/.test(html) &&
      /shard: 'shardQuestScreen'/.test(html) && /function renderShardQuests\(\)/.test(html));

    check(file + ': the shard quests pay shards off lifetime kills',
      /var SHARD_QUEST_DEFS = \[/.test(html) &&
      /function refreshShardQuests\(\)/.test(html) &&
      /if \(earned > 0\) grantShards\(earned\);/.test(html));

    check(file + ': finishing a shard quest line issues the next one',
      /function finishShardQuest\(\)/.test(html) &&
      /id="shardFinishBtn"/.test(html) &&
      /meta\.round \+= 1;/.test(html) &&
      /var next = shardRoundQuests\(meta\.round\);[\s\S]{0,80}?saveShardQuests\(next\);/.test(html) &&
      /id: d\.id, goal: Math\.round\(d\.goal \* mult\), shards: d\.shards \+ round/.test(html));

    check(file + ': five shards brew a random potion, three per character',
      /var POTION_COST = 5, MAX_CHAR_BUFFS = 3;/.test(html) &&
      /function brewPotion\(\)/.test(html) &&
      /held\.length >= MAX_CHAR_BUFFS/.test(html) &&
      /saveShards\(loadShards\(\) - POTION_COST\)/.test(html));

    check(file + ': the cheese potion is the strongest vial',
      /id: 'cheese'[\s\S]{0,200}?dmg: 0\.45, hp: 0\.45/.test(html));

    // Ten more vials: every one needs an id, a weight and a real dmg/hp bonus.
    const potionBlock = (/var POTIONS = \[([\s\S]*?)\n    \];/.exec(html) || [])[1] || '';
    const potions = (potionBlock.match(/\{ id: '/g) || []).length;
    check(file + ': the lab holds 15 potions, 10 of them new',
      potions === 15 &&
      ['ember', 'moon', 'frost', 'vampire', 'storm', 'guardian', 'phoenix', 'titan', 'dragon', 'void']
        .every((id) => new RegExp("id: '" + id + "'").test(potionBlock)) &&
      // weight must stay a positive ticket count or the odds table divides by a lie
      !/weight: 0[,}]/.test(potionBlock) &&
      /weight: 1,/.test(potionBlock) && /weight: 3,/.test(potionBlock));

    check(file + ': the lab shows the drop chance of every potion',
      /id="potionOdds"/.test(html) &&
      /function potionTickets\(\)/.test(html) &&
      /function potionChance\(id\)/.test(html) &&
      /return p && total \? \(p\.weight \/ total\) \* 100 : 0;/.test(html) &&
      /function renderPotionOdds\(\)/.test(html) &&
      /renderPotionOdds\(\);\s*var res = document\.getElementById\('brewResult'\);/.test(html) &&
      /var pct = potionChance\(p\.id\);\s*\n\s*var label = pct >= 10 \? pct\.toFixed\(0\) : pct\.toFixed\(1\);/.test(html));

    check(file + ': potions actually reach damage and HP',
      /function potionDmgMult\(\)/.test(html) && /function potionHpMult\(\)/.test(html) &&
      (html.match(/pickupDmgMult\(\) \* lvDmgMult\(\) \* potionDmgMult\(\)/g) || []).length >= 6 &&
      /charBaseHp\(selectedChar, playerLevel\) \* potionHpMult\(\) \* allyHpMult\(\) \* skinHpMult\(\)/.test(html));

    // The lion used to scale to a 7,000 HP Sir-Cosmic — under a third of a Slayer's.
    check(file + ': Sir-Cosmic\'s lion is a real fight now',
      /sir_cosmic: 24000/.test(html));
  });
}

// --- spells: Archmage Vex's shop beside character select ----------------------
{
  console.log('\n===== spell shop =====');
  ['index.html', 'index.standalone.html'].forEach((file) => {
    const html = fs.readFileSync(path.join(ROOT, file), 'utf8');

    check(file + ': the mage has a shop beside character select and in the battle shop',
      /id="spellShopBtn"/.test(html) && /id="shopSpellBtn"/.test(html) &&
      /id="spellShopScreen"/.test(html) && /Archmage Vex/.test(html) &&
      /function openSpellShop\(fromShop\)/.test(html));

    check(file + ': the five spells are the five asked for, priced in boss points',
      /id: 'firerain'[\s\S]{0,120}?cost: 6/.test(html) &&
      /id: 'frost'[\s\S]{0,140}?cost: 5/.test(html) &&
      /id: 'bolt'[\s\S]{0,130}?cost: 8/.test(html) &&
      /id: 'rage'[\s\S]{0,120}?cost: 5/.test(html) &&
      /id: 'ninja'[\s\S]{0,120}?cost: 12/.test(html) &&
      /bossPoints -= s\.cost; savePoints\(\);/.test(html));

    check(file + ': buying stacks copies and each cast spends exactly one',
      /spellStock\[id\] = spellCount\(id\) \+ 1; saveSpellStock\(\);/.test(html) &&
      /spellStock\[id\] = spellCount\(id\) - 1; saveSpellStock\(\);/.test(html));

    check(file + ': fire rain falls for ten seconds and lands area damage',
      /if \(id === 'firerain'\) \{ spellFireRain = 600;/.test(html) &&
      /if \(spellFireTick % 18 === 0\)/.test(html) &&
      /if \(Math\.abs\(t\.x - b\.x\) < 62\) spellHit\(t, 34\);/.test(html));

    check(file + ': frosting weather slows every enemy for ten seconds and restores them',
      /if \(id === 'frost'\) \{ spellFrost = 600;/.test(html) &&
      /t\.speed = Math\.max\(0\.2, t\.speed \* 0\.4\);/.test(html) &&
      /r\.obj\.speed = r\.speed; r\.obj\.__frostSlow = false;/.test(html));

    check(file + ': lightning strikes the whole arena for a quarter of max HP',
      /spellHit\(t, Math\.max\(1, Math\.round\(\(t\.maxHp \|\| 100\) \* 0\.25\)\)\);/.test(html));

    check(file + ': rage raises both damage and speed',
      /function spellRageDmgMult\(\) \{ return spellRage > 0 \? 1\.65 : 1; \}/.test(html) &&
      /function spellRageSpeedMult\(\) \{ return spellRage > 0 \? 1\.35 : 1; \}/.test(html) &&
      /spellRageSpeedMult\(\); \}/.test(html) &&
      (html.match(/spellRageDmgMult\(\)/g) || []).length >= 6);

    check(file + ': the summoned ninja has 1000 HP and fights like the ninja',
      /type: 'spell_ninja', hp: 1000, maxHp: 1000/.test(html) &&
      /spellKunai\.push\(\{ x: a\.x \+ a\.facing \* 14/.test(html) &&
      /spellHit\(nearest, 34\);/.test(html) &&
      /a\.type === 'spell_ninja'/.test(html));

    check(file + ': spells are driven by the frame and drawn on the canvas',
      /updateSpellTick\(\);/.test(html) && /drawSpellFX\(\);/.test(html) &&
      /ctx\.fillText\('\\uD83D\\uDD25 FIRE RAIN '/.test(html));

    check(file + ': a character\'s potion slots can be changed again',
      /function removeCharBuff\(target, idx\)/.test(html) &&
      /data-buff-idx="/.test(html) &&
      /held\.splice\(idx, 1\);/.test(html));
  });
}

// --- STREAK + ACHIEVEMENT ACCOUNTING (v3.1.0) --------------------------------
{
  console.log('\n===== daily streak / record accounting =====');
  ['index.html', 'index.standalone.html'].forEach((file) => {
    const html = fs.readFileSync(path.join(ROOT, file), 'utf8');

    check(file + ': the daily streak has real storage behind it',
      /var DAILY_STREAK_KEY = 'sm_daily_streak', DAILY_BEST_KEY = 'sm_daily_best', DAILY_LAST_KEY = 'sm_daily_lastDone';/.test(html) &&
      /function dailyStreakNow\(\)/.test(html) &&
      /function dailyStreakBest\(\)/.test(html) &&
      /function touchDailyStreak\(quests\)/.test(html) &&
      // The panel must read the live value, not the raw key it used to show forever.
      /if \(streakEl\) streakEl\.textContent = dailyStreakNow\(\);/.test(html) &&
      /if \(bestStreakEl\) bestStreakEl\.textContent = dailyStreakBest\(\);/.test(html) &&
      /id="dailyBestStreak"/.test(html));

    check(file + ': the streak advances once per day, never twice',
      /if \(last === today\) return false;/.test(html) &&
      /var prev = last === dayKey\(-1\) \? parseInt\(localStorage\.getItem\(DAILY_STREAK_KEY\) \|\| '0', 10\) : 0;/.test(html) &&
      // A missed day is a lapsed streak, not the old number carried forward.
      /if \(last !== dayKey\(0\) && last !== dayKey\(-1\)\) return 0;/.test(html) &&
      // Only a fully cleared board counts.
      /var complete = quests\.length > 0 && quests\.every\(function \(q\) \{ return !!q\.done; \}\);/.test(html) &&
      /var streakHit = touchDailyStreak\(daily\) \? dailyStreakNow\(\) : 0;/.test(html));

    check(file + ': campaign clears are counted for every campaign track',
      /function achCampaignCleared\(\)/.test(html) &&
      /return cleared\(campaignProgress, CAMPAIGN_LEVELS\.length\)/.test(html) &&
      /\+ cleared\(soldierProgress, SOLDIER_CAMPAIGN_LEVELS\.length\)/.test(html) &&
      /\+ cleared\(shadowProgress, SHADOW_CAMPAIGN_LEVELS\.length\);/.test(html) &&
      /return progress >= total \? total : progress - 1;/.test(html) &&
      /campaign: achCampaignCleared\(\),/.test(html));

    check(file + ': Ultra counts as an unlocked character',
      /var all = \['fighter', 'soldier', 'super', 'mage', 'ninja', 'bots', 'knight', 'hyper', 'ultra', 'cheeser', 'phantom', 'slayer', 'taoist', 'antidot'\];/.test(html));

    // ---- Antidot: The Second Coming -------------------------------------------
    const anNum = (re) => { const m = html.match(re); return m ? Number(m[1]) : NaN; };
    check(file + ': Antidot is The Second Coming with his stated numbers',
      anNum(/ANTIDOT_HP = (\d+)/) === 250 &&
      anNum(/ANTIDOT_SPEED_MULT = ([\d.]+)/) === 1.3 &&
      anNum(/ANTIDOT_TAKEN_MULT = ([\d.]+), ANTIDOT_ULT_TAKEN_MULT/) === 0.88 &&
      anNum(/ANTIDOT_LASER_DMG = (\d+), ANTIDOT_LASER_TICK = (\d+), ANTIDOT_LASER_DUR = (\d+)/) === 2 &&
      anNum(/ANTIDOT_LASER_TICK = (\d+), ANTIDOT_LASER_DUR/) === 15 &&
      anNum(/ANTIDOT_LASER_DUR = (\d+), ANTIDOT_LASER_CD/) === 300);
    check(file + ': gravity pulse, orb rain, lunge and orb blaze carry their damage',
      anNum(/ANTIDOT_GRAV_DMG = (\d+)/) === 35 &&
      anNum(/ANTIDOT_ORB_DMG = (\d+), ANTIDOT_ORB_CD = (\d+), ANTIDOT_ORB_COUNT = (\d+)/) === 5 &&
      anNum(/ANTIDOT_ORB_COUNT = (\d+)/) === 6 &&
      anNum(/ANTIDOT_LUNGE_DMG = (\d+)/) === 35 &&
      anNum(/ANTIDOT_BLAZE_DMG = (\d+), ANTIDOT_BLAZE_TICK = (\d+), ANTIDOT_BLAZE_DUR = (\d+)/) === 2 &&
      anNum(/ANTIDOT_BLAZE_TICK = (\d+), ANTIDOT_BLAZE_DUR/) === 9 &&
      anNum(/ANTIDOT_BLAZE_DUR = (\d+)/) === 600 &&
      /ANTIDOT_BLAZE_HALF_W = 25/.test(html));
    check(file + ': Antidot punch and kick are the fighter moves',
      /function performAntidotPunch\(\) \{ performPunch\(\); \}/.test(html) &&
      /function performAntidotBlast\(\) \{ performKickFighter\(\); \}/.test(html) &&
      /isKickDashing/.test(html));
    check(file + ': Antidot is a permanent purchase, and his card is locked until bought',
      /let boughtAntidot = localStorage\.getItem\('sm_boughtAntidot'\) === 'true';/.test(html) &&
      /if \(c === 'antidot'\) return boughtAntidot;/.test(html) &&
      /if \(c === 'antidot'\) return; \/\/ permanent/.test(html) &&
      /else if \(c === 'antidot' && totalPoints >= ANTIDOT_COST && bossPoints >= ANTIDOT_BOSS_COST\)/.test(html) &&
      /id="charAntidot"/.test(html) && /id="antidotLock"/.test(html) &&
      /if \(anLock\) anLock\.classList\.toggle\('hidden', isCharBought\('antidot'\)\);/.test(html));
    check(file + ': Antidot takes over the screen name, HP, speed and damage taken',
      /case 'antidot': return ANTIDOT_HP;/.test(html) &&
      /PLAYER_MAX_HP_CURRENT = ANTIDOT_HP;/.test(html) &&
      /if \(selectedChar === 'antidot'\) spdMult \*= ANTIDOT_SPEED_MULT;/.test(html) &&
      /if \(selectedChar === 'antidot'\) dmg = Math\.max\(1, Math\.floor\(dmg \* ANTIDOT_TAKEN_MULT \* \(antidotAwakened\(\) \? ANTIDOT_ULT_TAKEN_MULT : 1\)\)\);/.test(html));
    check(file + ': every Antidot ability is implemented and hooked into the frame',
      /function performAntidotLaser\(\)/.test(html) &&
      /function performAntidotGravity\(\)/.test(html) &&
      /function performAntidotOrbRain\(\)/.test(html) &&
      /function performAntidotLunge\(\)/.test(html) &&
      /function performAntidotUlt\(\)/.test(html) &&
      /function antidotBeamTick\(dmg, halfW, source\)/.test(html) &&
      /updateTaoistAbilities\(\); updateAntidotAbilities\(\);/.test(html));
    check(file + ': the green eye laser ticks 2 damage every 0.25s for 5 seconds',
      /antidotBeamTick\(ANTIDOT_LASER_DMG, 8, 'laser'\)/.test(html) &&
      /function antidotAimPoint\(\)/.test(html) &&
      /var aim = antidotAimPoint\(\);\n      var dx0 = aim\.x - eyeX/.test(html) &&
      /antidotLaser = \{ timer: ANTIDOT_LASER_DUR, tick: 0 \};/.test(html) &&
      /if \(antidotLaser\.tick % ANTIDOT_LASER_TICK === 0\)/.test(html) &&
      /if \(antidotLaser\.timer <= 0\) \{ antidotLaser = null;/.test(html));
    check(file + ': gravity pulse and orb rain land their damage in an area',
      /hitBandScaled\(stick\.x, ANTIDOT_GRAV_RADIUS, ANTIDOT_GRAV_DMG, 'slam'\)/.test(html) &&
      /antidotOrbs\.push\(\{ x: ox, y: -40 - i \* 55, vy: 7\.5 \+ i \* 0\.35, dmg: ANTIDOT_ORB_DMG \}\)/.test(html) &&
      /hitBandScaled\(o\.x, ANTIDOT_ORB_RADIUS, o\.dmg, 'orb'\)/.test(html) &&
      /antidotOrbs = antidotOrbs\.filter\(function\(o\) \{ return o\.y < GROUND_Y - 14; \}\)/.test(html));
    check(file + ': the lunge is a flying pass that returns him to the ground',
      /hitBandScaled\(midX, ANTIDOT_LUNGE_DIST \/ 2 \+ 55, ANTIDOT_LUNGE_DMG, 'lunge'\)/.test(html) &&
      /stick\.y = GROUND_Y - Math\.sin\(prog \* Math\.PI\) \* 125;/.test(html) &&
      /stick\.y = GROUND_Y; stick\.vy = 0; stick\.state = 'idle';/.test(html));
    check(file + ': orb blaze rises, charges, beams for 10s, then falls',
      /antidotBlaze = \{ phase: 'rise', timer: ANTIDOT_BLAZE_RISE, tick: 0 \};/.test(html) &&
      /antidotBlaze\.phase = 'charge';/.test(html) &&
      /antidotBlaze\.phase = 'beam'; antidotBlaze\.timer = ANTIDOT_BLAZE_DUR/.test(html) &&
      /antidotBeamTick\(ANTIDOT_BLAZE_DMG, ANTIDOT_BLAZE_HALF_W, 'blaze'\)/.test(html) &&
      /antidotBlaze\.phase = 'fall';/.test(html));
    check(file + ': his beam damages every enemy family, bosses included',
      /dummies\.forEach\(function\(d\) \{ if \(d\.alive && reaches\(d\.x, GROUND_Y - 30, 14\)\) dealDamageToDummy\(d, dmg, source\); \}\)/.test(html) &&
      /if \(boss && boss\.alive && reaches\(boss\.x, GROUND_Y - 40, 20\)\) dealDamageToBoss\(dmg, source\)/.test(html) &&
      /dealUltraBossDamage\(dmg\)/.test(html) &&
      /dealColossalDamage\(dmg, source\)/.test(html));
    check(file + ': Antidot responds to every input device',
      /else if \(selectedChar === 'antidot'\) performAntidotPunch\(\);/.test(html) &&
      /else if \(selectedChar === 'antidot'\) performAntidotLaser\(\);/.test(html) &&
      /else if \(selectedChar === 'antidot'\) performAntidotGravity\(\);/.test(html) &&
      /else if \(selectedChar === 'antidot'\) performAntidotLunge\(\);/.test(html) &&
      /else if \(selectedChar === 'antidot'\) performAntidotOrbRain\(\);/.test(html) &&
      /\} else if \(selectedChar === 'antidot'\) \{\n        if \(e\.key === '1'\) performAntidotLaser\(\);/.test(html) &&
      /if \(e\.button === 2\) performAntidotBlast\(\); else performAntidotPunch\(\);/.test(html) &&
      /selectedChar === 'antidot' \? performAntidotLunge\(\) : performParry\(\)/.test(html));
    check(file + ': Antidot is drawn with a green eye, green beams and falling orbs',
      /ANTIDOT \(The Second Coming\): one burning green eye/.test(html) &&
      /ctx\.fillStyle = ANTIDOT_GREEN;/.test(html) &&
      /if \(antidotLaser\) anBeam\(8, 20, 3, 0\.85\);/.test(html) &&
      /if \(antidotBlaze && antidotBlaze\.phase === 'beam'\) anBeam\(50, 96, 16, 1\);/.test(html) &&
      /antidotOrbs\.forEach\(function\(o\) \{/.test(html) &&
      !/burning eye and a pen/.test(html));

    // Run the real streak functions against a stub store instead of trusting the text.
    const from = html.indexOf('    // ---- daily streak:');
    const to = html.indexOf('    // ---- the taoist line:');
    check(file + ': streak source found', from > 0 && to > from);
    if (from < 0 || to <= from) return;
    const src = html.slice(from, to);
    const store = {};
    const fakeStore = {
      getItem: (k) => (k in store ? store[k] : null),
      setItem: (k, v) => { store[k] = String(v); },
      removeItem: (k) => { delete store[k]; }
    };
    const board = [{ id: 'kills', done: true, goal: 15, progress: 15 }, { id: 'points', done: true, goal: 150, progress: 150 }, { id: 'rounds', done: true, goal: 3, progress: 3 }];
    const mk = new Function('localStorage', 'loadDailyQuests', src + '\nreturn { dailyStreakNow, dailyStreakBest, touchDailyStreak, dayKey };');
    const S = mk(fakeStore, () => board);
    const key = (n) => S.dayKey(n);

    const t = {};
    t.freshNow = S.dailyStreakNow();
    t.first = S.touchDailyStreak(board);
    t.afterFirst = S.dailyStreakNow();
    t.second = S.touchDailyStreak(board);
    t.afterSecond = S.dailyStreakNow();
    fakeStore.setItem('sm_daily_lastDone', key(-1));
    fakeStore.setItem('sm_daily_streak', 4);
    t.extends = S.touchDailyStreak(board);
    t.afterExtend = S.dailyStreakNow();
    fakeStore.setItem('sm_daily_lastDone', key(-2));
    fakeStore.setItem('sm_daily_streak', 9);
    t.lapsed = S.dailyStreakNow();
    fakeStore.setItem('sm_daily_lastDone', key(0));
    fakeStore.setItem('sm_daily_streak', 3);
    t.bestKept = S.dailyStreakBest();

    check(file + ': the streak starts at 1 on the first cleared board',
      t.freshNow === 0 && t.first === true && t.afterFirst === 1, JSON.stringify(t));
    check(file + ': clearing the board twice in a day does not double the streak',
      t.second === false && t.afterSecond === 1, JSON.stringify(t));
    check(file + ': yesterday extends the streak, a missed day resets it',
      t.extends === true && t.afterExtend === 5 && t.lapsed === 0, JSON.stringify(t));
    check(file + ': the best streak record outlives the current one', t.bestKept >= 4, JSON.stringify(t));
  });
}

// --- v3.2.0 CONTENT: rank ladder, bonus music, new skins, menu, shop ----------
{
  console.log('\n===== ranks / bonus music / skins / menu / shop =====');
  ['index.html', 'index.standalone.html'].forEach((file) => {
    const html = fs.readFileSync(path.join(ROOT, file), 'utf8');

    check(file + ': the rank ladder has fifteen tiers, six above Immortal',
      /name: 'IMMORTAL'/.test(html) && /name: 'ASCENDANT'/.test(html) &&
      /name: 'CELESTIAL'/.test(html) && /name: 'ETERNAL'/.test(html) &&
      /name: 'VOID'/.test(html) && /name: 'SUPREME'/.test(html) &&
      /name: 'TRANSCENDENT'/.test(html) && /min: 135000/.test(html));

    // A tier whose threshold is not above the previous one can never be current.
    const mins = [...html.matchAll(/\{ name: '[A-Z]+',\s+icon: '[^']+', min: (\d+)/g)].map((m) => Number(m[1]));
    check(file + ': every rank threshold is higher than the one before',
      mins.length === 15 && mins[0] === 0 && mins.every((n, i) => i === 0 || n > mins[i - 1]), mins.join(','));

    check(file + ': the rank screen shows rank points, not the wallet',
      /if \(rp\) rp\.textContent = rankPointText\(rankPoints\);/.test(html) &&
      /rankPointText\(rankPoints\) \+ ' rank pts'/.test(html) &&
      /<\/span> rank pts\)/.test(html));

    check(file + ': the menu carries a live rank-progress record strip',
      /id="menuRankBar"/.test(html) && /id="menuRankNext"/.test(html) &&
      /id="menuBestWave"/.test(html) && /id="menuStreak"/.test(html) &&
      /id="menuAchCount"/.test(html) && /function updateMenuRecord\(\)/.test(html) &&
      /bar\.style\.width = pct \+ '%';/.test(html) &&
      /updateMenuRecord\(\);\n    startMenuMusic\(\);/.test(html));

    check(file + ': RANKS opens the ladder directly and returns to the menu',
      /id="ranksBtn"/.test(html) && /var rankFromMenu = false;/.test(html) &&
      /getElementById\('ranksBtn'\)\.addEventListener\('click', function \(\) \{\n      rankFromMenu = true;/.test(html) &&
      /if \(rankFromMenu\) \{/.test(html));

    check(file + ': three bonus tracks are not tied to a map',
      /neondrive: \{ bpm: 118, vol: 0\.3, rain: false, bar: neonDriveBar \}/.test(html) &&
      /frostbound: \{ bpm: 92, vol: 0\.32, rain: false, bar: frostboundBar \}/.test(html) &&
      /embercircuit: \{ bpm: 150, vol: 0\.3, rain: false, bar: emberCircuitBar \}/.test(html) &&
      /function neonDriveBar\(ac, dest, t0, bar, step\)/.test(html) &&
      /function frostboundBar\(ac, dest, t0, bar, step\)/.test(html) &&
      /function emberCircuitBar\(ac, dest, t0, bar, step\)/.test(html) &&
      (html.match(/sub: 'Bonus track · no map'/g) || []).length === 3);

    check(file + ': no map can claim a bonus track',
      !/return '(neondrive|frostbound|embercircuit)'/.test(html));

    check(file + ': two new universal skins are for sale',
      /id: 'storm_warden'/.test(html) && /cost: 18, desc: '\+22% DMG · \+18% SPD'/.test(html) &&
      /id: 'pharaoh'/.test(html) && /cost: 22, desc: '\+30% HP · \+12% DMG'/.test(html));

    check(file + ': both skins actually change the stats they advertise',
      /if \(selectedSkin === 'storm_warden'\) return 1\.22;/.test(html) &&
      /selectedSkin === 'storm_warden' \? 1\.18 : 1/.test(html) &&
      /if \(selectedSkin === 'pharaoh'\) return 1\.12;/.test(html) &&
      /selectedSkin === 'pharaoh' \? 1\.3 : 1/.test(html));

    check(file + ': both skins draw a costume on any character',
      /else if \(__skin === 'storm_warden'\) \{\n        \/\/ ---- Storm Warden/.test(html) &&
      /else if \(__skin === 'pharaoh'\) \{\n        \/\/ ---- Pharaoh/.test(html) &&
      /Nemes headdress/.test(html) && /Crawling arcs/.test(html));

    check(file + ': the shop sells two new permanent upgrades',
      /rankBoost: 3, lifesteal: 3/.test(html) &&
      /rankBoost: parseInt\(localStorage\.getItem\('sm_upg_rankBoost'\)/.test(html) &&
      /lifesteal: parseInt\(localStorage\.getItem\('sm_upg_lifesteal'\)/.test(html) &&
      /data-upgrade="rankBoost"/.test(html) && /data-upgrade="lifesteal"/.test(html));

    check(file + ': both upgrades change how a run pays out',
      /var rankGain = killSource \? Math\.floor\(n \* \(1 \+ getShopUpgradeEffect\('rankBoost'\)\)\) : n;/.test(html) &&
      /grantPoints\(killPts, true\);/.test(html) &&
      /var heal = selectedSkin === 'ninja_vampire' \? Math\.round\(dmg\) : 0;/.test(html) &&
      /lifestealPool \+= dmg \* steal;/.test(html) &&
      /lifestealPool = 0;\n      playerHP = PLAYER_MAX_HP_CURRENT;/.test(html) &&
      /case 'rankBoost': return shopUpgrades\.rankBoost \* 0\.15;/.test(html) &&
      /case 'lifesteal': return shopUpgrades\.lifesteal \* 0\.01;/.test(html));

    check(file + ': each shop row now shows the level it is buying',
      /var lvLabel = 'Lv' \+ \(lvl \+ 1\) \+ '\/' \+ maxLvl \+ ' · ' \+ cost/.test(html) &&
      /btn\.title = 'Level ' \+ lvl \+ '\/' \+ maxLvl/.test(html));
  });
}

// --- menu hub, shop filters, bonus music, extended ranks, new skins ----------
// The screens a player touches before every round. Ranks are checked by running
// currentRank() itself, so the ladder is verified by behaviour, not by spelling.
{
  console.log('\n===== menu, shop, music, ranks and skins =====');
  ['index.html', 'index.standalone.html'].forEach((file) => {
    const html = fs.readFileSync(path.join(ROOT, file), 'utf8');

    // ---- ranks ----
    const rankBlock = /const RANKS = \[([\s\S]*?)\n    \];/.exec(html);
    let ranks = [];
    if (rankBlock) { try { ranks = vm.runInNewContext('[' + rankBlock[1] + ']'); } catch (e) { ranks = []; } }

    check(file + ': the rank ladder has 15 tiers, all strictly ascending',
      ranks.length === 15 && ranks.every((r, i) => i === 0 ? r.min === 0 : r.min > ranks[i - 1].min));

    check(file + ': the six long-road tiers are all present',
      ['ASCENDANT', 'CELESTIAL', 'ETERNAL', 'VOID', 'SUPREME', 'TRANSCENDENT']
        .every((n) => ranks.some((r) => r.name === n)));

    // Behaviour: walk the same function the UI calls.
    let rankWalk = false;
    if (ranks.length) {
      const src = /function currentRank\(points\) \{[\s\S]*?\n    \}/.exec(html);
      if (src) {
        try {
          const ctx = vm.createContext({ RANKS: ranks, rankPoints: 0, Math: Math });
          vm.runInContext(src[0], ctx);
          const c0 = ctx.currentRank(0), c1 = ctx.currentRank(250), cMax = ctx.currentRank(135000);
          rankWalk = c0.rank.name === 'WOOD' && c0.toNext === 250 &&
            c1.rank.name === 'STONE' && c1.next.name === 'BRONZE' &&
            cMax.rank.name === 'TRANSCENDENT' && cMax.next === null;
        } catch (e) { rankWalk = false; }
      }
    }
    check(file + ': currentRank() walks the extended ladder correctly', rankWalk);

    check(file + ': the rank screen explains how rank points are earned',
      /How to get rank points:/.test(html) &&
      /rank pts for every enemy you kill, in any mode/.test(html) &&
      /Every point reward counts too — codes, quests, campaign clears and bosses/.test(html) &&
      /Spending points never lowers your rank — it only ever climbs/.test(html) &&
      /Shop <b class="text-amber-200">Rank Boost<\/b>/.test(html));

    // Rank must never lag behind the points a player actually holds. It used to: only
    // enemy kills raised it, so codes/quests/campaign rewards left a 100k save on a low
    // tier. The counter is now clamped up to the balance on load and grantPoints() raises
    // both numbers everywhere.
    check(file + ': rank points are clamped up to the saved balance on load',
      /let rankPoints = Math\.max\(loadNum\('sm_rankPoints', 0\), totalPoints\);/.test(html) &&
      /try \{ savePoints\(\); \} catch \(e\) \{\}/.test(html));

    check(file + ': every point reward pays the rank ladder too',
      /function grantPoints\(n, killSource\)/.test(html) &&
      /totalPoints \+= n;/.test(html) &&
      /rankPoints \+= Math\.max\(n, rankGain\);/.test(html) &&
      // Only grantPoints may add points; no stray `totalPoints +=` can skip the ladder.
      (html.match(/totalPoints \+=/g) || []).length === 1 &&
      /RANK UP — /.test(html));

    // Behaviour, not spelling: run grantPoints() against stubs.
    let grantOk = false;
    const gpSrc = /function grantPoints\(n, killSource\) \{[\s\S]*?\n    \}/.exec(html);
    if (gpSrc && rankWalk) {
      try {
        const ctx = vm.createContext({
          RANKS: ranks, totalPoints: 0, rankPoints: 0, gameState: 'menu', CW: 800,
          getShopUpgradeEffect: function () { return 0; },
          savePoints: function () {}, createTextParticle: function () {}, Math: Math
        });
        vm.runInContext(/function currentRank\(points\) \{[\s\S]*?\n    \}/.exec(html)[0], ctx);
        vm.runInContext(gpSrc[0], ctx);
        ctx.grantPoints(10, true);
        const kill = { pts: ctx.totalPoints, rank: ctx.rankPoints };
        ctx.grantPoints(0); ctx.grantPoints(-50);
        const noop = { pts: ctx.totalPoints, rank: ctx.rankPoints };
        ctx.totalPoints = 100000; ctx.rankPoints = 40000;
        ctx.grantPoints(5000);
        grantOk = kill.pts === 10 && kill.rank === 10 &&
          noop.pts === 10 && noop.rank === 10 &&
          ctx.totalPoints === 105000 && ctx.rankPoints === 45000;
      } catch (e) { grantOk = false; }
    }
    check(file + ': grantPoints() raises wallet and rank together', grantOk);

    check(file + ': the rank screen shows progress to the next tier',
      /id="rankScreenNextLabel"/.test(html) && /id="rankScreenBar"/.test(html) &&
      /cur\.next \? \(rankPointText\(cur\.toNext\) \+ ' to ' \+ cur\.next\.name\)/.test(html) &&
      /NEXT<\/span>/.test(html));

    // ---- bonus music (no map owns these) ----
    check(file + ': three bonus tracks are registered off-map',
      ['neondrive', 'frostbound', 'embercircuit'].every((id) => new RegExp(id + ': \\{ bpm:').test(html)) &&
      ['neonDriveBar', 'frostboundBar', 'emberCircuitBar'].every((f) => new RegExp('function ' + f + '\\(').test(html)) &&
      // Each one needs its own chord material, not a clone of a map theme.
      ['NEON_CHORDS', 'FROST_CHORDS', 'EMBER_CHORDS'].every((c) => new RegExp('var ' + c + ' = \\[').test(html)));

    check(file + ': the player lists them as bonus tracks on their own shelf',
      (html.match(/sub: 'Bonus track · no map'/g) || []).length === 3 &&
      /🗺️ Map themes/.test(html) && /🎧 Bonus tracks — no map/.test(html) &&
      /shelf\.pick/.test(html));

    // Every composed track must be reachable from the player: desert, cave, landscape and
    // the Time Chainer's theme used to exist but were absent from the song list.
    const trackBlock = /var THEME_TRACKS = \{([\s\S]*?)\n    \};/.exec(html);
    const composed = trackBlock ? [...trackBlock[1].matchAll(/^\s{6}(\w+): \{/gm)].map((m) => m[1]) : [];
    // Parse only the SONGS array: ids like 'water' and 'cheese' also exist in TRAITS.
    const songBlock = /var SONGS = \[([\s\S]*?)\n    \];/.exec(html);
    const listed = songBlock ? [...songBlock[1].matchAll(/id: '(\w+)'/g)].map((m) => m[1]) : [];
    check(file + ': every composed track is selectable in the player',
      composed.length >= 19 && composed.every((id) => listed.includes(id)) &&
      ['desert', 'cave', 'landscape', 'timechainer'].every((id) => listed.includes(id)) &&
      listed.length === new Set(listed).size);

    // ---- the two new skins ----
    check(file + ': Storm Warden and Pharaoh are universal skins',
      /\{ id: 'storm_warden', char: 'fighter'/.test(html) &&
      /\{ id: 'pharaoh', char: 'soldier'/.test(html) &&
      /if \(selectedSkin === 'storm_warden'\) return 1\.22;/.test(html) &&
      /if \(selectedSkin === 'pharaoh'\) return 1\.12;/.test(html) &&
      /selectedSkin === 'storm_warden' \? 1\.18 : 1/.test(html) &&
      /selectedSkin === 'pharaoh' \? 1\.3 : 1/.test(html));

    check(file + ': both new skins have their own costume art',
      /__skin === 'storm_warden'\) \{[\s\S]{0,160}Storm Warden/.test(html) &&
      /__skin === 'pharaoh'\) \{[\s\S]{0,160}Pharaoh/.test(html) &&
      /const SKIN_COST_MULT = 2;/.test(html));

    // ---- shop ----
    const catBlock = /var SHOP_CAT_OF = \{([\s\S]*?)\n    \};/.exec(html);
    const catBody = catBlock ? catBlock[1] : '';
    const upgrades = [...new Set([...html.matchAll(/data-upgrade="([A-Za-z]+)"/g)].map((m) => m[1]))];
    check(file + ': every shop upgrade belongs to a category',
      upgrades.length >= 15 && upgrades.every((u) => new RegExp('\\b' + u + ':').test(catBody)));

    check(file + ': the shop filters by category and shows owned levels',
      /data-shopcat="all"/.test(html) && /data-shopcat="combat"/.test(html) &&
      /data-shopcat="meta"/.test(html) && /data-shopcat="allies"/.test(html) &&
      /function applyShopCat\(cat\)/.test(html) &&
      /tag\.className = 'shopLvl/.test(html) &&
      /tag\.textContent = lvl \+ '\/' \+ maxLvl;/.test(html));

    check(file + ': the two newer upgrades are in the shop',
      /data-upgrade="rankBoost"/.test(html) && /data-upgrade="lifesteal"/.test(html) &&
      /case 'rankBoost': return shopUpgrades\.rankBoost \* 0\.15;/.test(html) &&
      /case 'lifesteal': return shopUpgrades\.lifesteal \* 0\.01;/.test(html));

    // ---- menu ----
    check(file + ': every screen sits on its own menu tile',
      ['campaignBtn', 'questsBtn', 'ranksBtn', 'customizeBtn', 'achievementsBtn', 'settingsBtn', 'lionShopBtn']
        .every((id) => new RegExp('id="' + id + '" class="menuTile').test(html)) &&
      (html.match(/class="menuTile/g) || []).length === 7);

    check(file + ': the menu scrolls on short screens instead of clipping',
      /id="menuScreen" class="fixed inset-0 bg-slate-900 overflow-y-auto z-50"/.test(html) &&
      /min-h-full w-full flex flex-col items-center justify-center px-3 py-6/.test(html));

    check(file + ': PLAY is pinned on phone and landscape viewports',
      /@media \(max-width: 560px\), \(orientation: landscape\) and \(max-height: 560px\)/.test(html) &&
      /#playBtn \{ position: sticky; bottom: 10px;/.test(html));

    check(file + ': the record strip and locked cards stay readable',
      /id="menuRecord"/.test(html) && /id="menuRankBar"/.test(html) &&
      /#charGrid > div > div\[id\$="Lock"\] \{ background: rgba\(15,23,42,0\.32\);/.test(html));

    // ---- NOVARITES (the secret boss) ----
    const novaNum = (re) => { const m = html.match(re); return m ? Number(m[1]) : NaN; };
    check(file + ': the menu corner hides the Novarites trigger',
      /id="novaritesSecret"/.test(html) &&
      /getElementById\('novaritesSecret'\)\.addEventListener\('click', function\(\) \{ startNovaritesFight\(\); \}\)/.test(html) &&
      /function startNovaritesFight\(\)/.test(html) &&
      /spawnNovarites\(\);/.test(html));

    check(file + ': Novarites has 4500 HP, a 100 shield and a 2500 HP phase two',
      novaNum(/NOVA_HP = (\d+)/) === 4500 &&
      novaNum(/NOVA_PHASE2_HP = (\d+)/) === 2500 &&
      novaNum(/NOVA_SHIELD_MAX = (\d+)/) === 100 &&
      /NOVA_SHIELD_REDUCE = 0\.7/.test(html) &&
      /mb\.phase = 2; mb\.hp = NOVA_PHASE2_HP; mb\.maxHp = NOVA_PHASE2_HP;/.test(html) &&
      /mb\.speed = NOVA_SPD \* 1\.75/.test(html) &&
      /mb\.shield = NOVA_SHIELD_MAX;/.test(html));

    check(file + ': the shield cuts damage by 70% until it breaks',
      /var shieldHit = Math\.max\(1, Math\.floor\(dmg \* \(1 - NOVA_SHIELD_REDUCE\)\)\);/.test(html) &&
      /mb\.shield = Math\.max\(0, mb\.shield - shieldHit\)/.test(html) &&
      /SHIELD BROKEN/.test(html));

    check(file + ': Novarites rotates star light, plasma and nightmare',
      /mb\.state = rot === 1 \? 'stars' : rot === 2 \? 'plasma' : 'nightmare';/.test(html) &&
      /novaStars\.push\(\{ x: sx, life: NOVA_STAR_WARN \+ 42, delay: NOVA_STAR_WARN, hit: false \}\)/.test(html) &&
      /novaBeam = \{ x: mb\.x, y: stick\.y - 35, dir: mb\.facing, timer:/.test(html) &&
      /novaNightmare = \{ timer: NOVA_NIGHTMARE_DUR, tick: 0/.test(html));

    check(file + ': Novarites has his own last-dance boss theme',
      /novarites: \{ bpm: 126, vol: 0\.6, rain: false, hall: true, bar: novaritesBar, bars: 48, lyricBar: novaBossLyricBar \}/.test(html) &&
      // The ballroom has air around it, so the voice sits in a room.
      /if \(T\.hall\) \{/.test(html) &&
      /hallFb\.gain\.value = 0\.24;/.test(html) &&
      // Clearly louder than the 0.26–0.36 map themes.
      0.6 > 0.36 &&
      /function novaritesBar\(ac, dest, t0, bar, step\)/.test(html) &&
      /\{ id: 'novarites',     name: 'Last Dance of the Sleepwalker'/.test(html) &&
      /function startNovaritesMusic\(\)/.test(html) &&
      /function stopNovaritesMusic\(\)/.test(html) &&
      /startNovaritesMusic\(\);/.test(html) &&
      /if \(novaMusicOn && \(!miniBosses\.some\(function\(m\) \{ return m\.alive && m\.type === 'novarites'; \}\)/.test(html));

    check(file + ': the lyric playtest sings the same song with words',
      /novarites_lyric: \{ bpm: 126, vol: 0\.6, rain: false, hall: true, bar: novaritesVocalBar, bars: 48, lyricBar: novaritesLyricBar \}/.test(html) &&
      /function novaritesVocalBar\(ac, dest, t0, bar, step\)/.test(html) &&
      /novaritesBar\(ac, dest, t0, bar, step\);/.test(html) &&
      (html.match(/\{ bar: \d+, +text: /g) || []).length >= 15 &&
      /\{ bar: 36, text: '' \}/.test(html) &&
      /if \(T\.lyricBar\) T\.lyricBar\(b\);/.test(html) &&
      /id="lyricOverlay"/.test(html) &&
      /id="lyricText"/.test(html) &&
      /function clearLyrics\(\)/.test(html) &&
      /clearLyrics\(\);\n    \}/.test(html) &&
      /\{ id: 'novarites_lyric', name: 'Last Dance \(Vocal Playtest\)'/.test(html));

    check(file + ': the wordless formant voice is really a sung, written phrase',
      // Five vowels, three formant centres each — the vowel bank a singer is built from.
      /var VOWEL_FORMANTS = \{/.test(html) &&
      ['a', 'e', 'i', 'o', 'u'].every(function (v) {
        return new RegExp(v + ': \\[\\d+, \\d+, \\d+\\]').test(html);
      }) &&
      // A sung syllable = three sources into a three-band formant bank, not a spoken word.
      /function _mVoice\(ac, dest, freq, vol, t, dur, vowel, opts\)/.test(html) &&
      /bp\.type = 'bandpass';/.test(html) &&
      // Held notes get a wide vibrato, passing ones only a hint; the mouth opens out of
      // a neutral shape; air is pushed through the vowel; a 3 kHz ring carries the voice.
      /var vib = opts\.vib === undefined \? \(dur > 0\.55 \? 22 : 13\) : opts\.vib;/.test(html) &&
      /bp\.frequency\.setValueAtTime\(NEUTRAL\[i\], t\);/.test(html) &&
      /var air = ac\.createBufferSource\(\); air\.buffer = _mNoiseBuf\(ac\); air\.loop = true;/.test(html) &&
      /ring\.frequency\.value = 2950;/.test(html) &&
      /drift\.frequency\.value = 0\.37 \+ rnd \* 0\.5;/.test(html) &&
      // Unstressed function words take the schwa instead of a full vowel.
      /x: \[500, 1500, 2500\]/.test(html) &&
      /the: 'x', a: 'x', an: 'x', and: 'x'/.test(html) &&
      // Portamento into the note and a gliding mouth shape between two vowels.
      /function novaHz\(midi\) \{ return 440 \* Math\.pow\(2, \(midi - 69\) \/ 12\); \}/.test(html) &&
      /o\.frequency\.setValueAtTime\(from, t\);\n        o\.frequency\.exponentialRampToValueAtTime\(freq, t \+ glideT\);/.test(html) &&
      /function novaTargets\(v\)/.test(html) &&
      /bp\.frequency\.linearRampToValueAtTime\(F2\[i\], t \+ Math\.max\(0\.14, dur \* 0\.62\)\)/.test(html) &&
      // Consonants and codas are what turn a vowel into a word.
      /function novaConsonant\(ac, dest, t, syl, freq, vol\)/.test(html) &&
      /function novaCoda\(ac, dest, t, syl, freq, vol\)/.test(html) &&
      /novaConsonant\(ac, dest, Math\.max\(0, at - 0\.03\), syl, f, vol\);/.test(html) &&
      /novaCoda\(ac, dest, at \+ dur \* 0\.88, syl, f, vol\);/.test(html) &&
      // Phrase dynamics and a harmony voice on the held notes.
      /var arc = 0\.82 \+ 0\.33 \* Math\.sin/.test(html) &&
      /var vol = 0\.19 \* arc \* lvl \* \(backing \? 0\.32 : 1\);/.test(html) &&
      // A wordless voice from bar one, and the band ducks under the singer.
      /if \(bar < 4\) \{[\s\S]{0,300}NOVA_CHORDS\[ci\]/.test(html) &&
      /if \(bar >= 4 && bar < 36\) level \*= 0\.86;/.test(html) &&
      /function novaThird\(midi\)/.test(html) &&
      /_mVoice\(ac, dest, novaHz\(midi - 12\)/.test(html) &&
      // The vocal is part of the song itself, so the normal boss version sings too, and
      // its words stay on screen with it.
      /novaSing\(ac, dest, t0, bar, step\);/.test(html) &&
      /function novaSing\(ac, dest, t0, bar, step\)/.test(html) &&
      /function novaBossLyricBar\(bar\)/.test(html) &&
      /id="lyricTag"/.test(html) &&
      /function novaLineAt\(bar\)/.test(html) &&
      // And no speech engine anywhere in the track.
      !/speechSynthesis/.test(html) &&
      !/SpeechSynthesisUtterance/.test(html));

    check(file + ': every lyric syllable sits on its own written note', (function () {
      // The score and the words are read out of the file and lined up: a line whose
      // syllable count drifted from its melody would silently mis-sing a word.
      const scoreSrc = (/var NOVA_PH_A[\s\S]*?var NOVA_PH_LAST = \[.*?\];/.exec(html) || [''])[0];
      const block = (/var NOVA_LYRICS = \[[\s\S]*?\n    \];/.exec(html) || [''])[0];
      if (!scoreSrc || !block) return false;
      const P = {};
      new Function('P', scoreSrc +
        ';P.A=NOVA_PH_A;P.B=NOVA_PH_B;P.C=NOVA_PH_C;P.D=NOVA_PH_D;P.CHOR=NOVA_PH_CHOR;' +
        'P.HOOK=NOVA_PH_HOOK;P.E=NOVA_PH_E;P.F=NOVA_PH_F;P.G=NOVA_PH_G;P.BR1=NOVA_PH_BR1;' +
        'P.BR2=NOVA_PH_BR2;P.FIN=NOVA_PH_FIN;P.LAST=NOVA_PH_LAST;')(P);
      const re = /\{ bar: (\d+), +text: [^\n]*,\n        s: \[([^\]]*)\], n: NOVA_PH_(\w+) \}/g;
      let m, lines = 0, bad = 0;
      while ((m = re.exec(block))) {
        lines++;
        const syl = m[2].split(',').map((s) => s.trim().replace(/^'|'$/g, '')).filter(Boolean);
        const notes = P[m[3]];
        if (!notes || notes.length !== syl.length) { bad++; continue; }
        for (let i = 1; i < notes.length; i++) if (notes[i][0] <= notes[i - 1][0]) bad++;
        for (const nt of notes) if (nt[0] < 0 || nt[0] > 31) bad++;
      }
      return lines >= 16 && bad === 0;
    })());

    check(file + ': Last Dance is sung by a recorded voice in the boss fight and the playtest',
      // A real voice is baked into an audio file by scripts/make_last_dance_vocal.cjs.
      // Both the boss theme (novarites) and the playtest (novarites_lyric) start it.
      fs.existsSync(path.join(ROOT, 'public', 'last-dance-vocal.mp3')) &&
      fs.statSync(path.join(ROOT, 'public', 'last-dance-vocal.mp3')).size > 200 * 1024 &&
      /function startNovaVocal\(ac, dest, when, theme\)/.test(html) &&
      /if \(theme === 'novarites' \|\| theme === 'novarites_lyric'\) \{[\s\S]{0,160}startNovaVocal\(ac, master,/.test(html) &&
      /novaSings = theme === 'novarites' \|\| theme === 'novarites_lyric';/.test(html) &&
      /src\.buffer = buf; src\.connect\(g\); g\.connect\(dest\);/.test(html) &&
      // The synth drops to a quiet double under the words so the held notes still sing.
      /var backing = novaVocalOn && bar >= 4;/.test(html) &&
      /var vol = 0\.19 \* arc \* lvl \* \(backing \? 0\.32 : 1\);/.test(html) &&
      // The band steps back while the voice sings, and comes back when it ends.
      /novaDuck = 0\.82; applyDuck\(\);/.test(html) &&
      /src\.onended = function \(\) \{ novaDuck = 1; applyDuck\(\); \};/.test(html));

    check(file + ': the last dance plays once and runs about three minutes',
      // 48 bars at 126 BPM = 182.9s.
      Math.round(48 * (60 / 126 / 2) * 16) === 183 &&
      /var totalBars = T\.bars \|\| 0;/.test(html) &&
      /if \(totalBars && b \+ 1 >= totalBars\) return;/.test(html) &&
      /var section = bar < 4 \? 'intro' : bar < 8 \? 'build' : bar < 16 \? 'themeA'/.test(html) &&
      /section === 'bridge' \? bar - 24 : section === 'climax' \? bar - 32 : bar - 40;/.test(html) &&
      /if \(section === 'outro' && local >= 6\)/.test(html));

    check(file + ': nightmare gas lasts 10s and bites every 2s',
      novaNum(/NOVA_NIGHTMARE_DUR = (\d+)/) === 600 &&
      novaNum(/NOVA_NIGHTMARE_TICK = (\d+)/) === 120 &&
      /if \(n\.tick % NOVA_NIGHTMARE_TICK === 0\) \{/.test(html) &&
      /if \(n\.timer <= 0\) novaNightmare = null;/.test(html) &&
      /drawNovaritesOverlay\(\);/.test(html));

    check(file + ': Novarites is drawn with a cloak, white eye, star eye and sleeping hat',
      /mb\.type === 'novarites'/.test(html) &&
      /drawStar4\(dx \+ 7, GROUND_Y - 90/.test(html) &&
      /ctx\.arc\(dx - 6, GROUND_Y - 90, 3\.6, 0, Math\.PI \* 2\); ctx\.fill\(\)/.test(html) &&
      /sleeping hat, drooping to the right/.test(html) &&
      /hatSway/.test(html) &&
      /for \(var hx6 = 0; hx6 <= 6; hx6\+\+\)/.test(html));

    check(file + ': his attacks and gas clear on death and between rounds',
      /if \(mb\.type === 'novarites'\) \{ novaStars = \[\]; novaBeam = null; novaNightmare = null; \}/.test(html) &&
      /updateNovaritesFx\(\);/.test(html) &&
      (html.match(/novaStars = \[\]; novaBeam = null; novaNightmare = null;/g) || []).length >= 4);
  });
}

// --- ADMIN: the Ban Hammer -----------------------------------------------------
// An admin-only chip beside the HP bar: arm it, tap the arena, and a hammer drops on that
// spot for 999999 damage through every shield, phase save and damage reduction.
{
  console.log('\n===== ban hammer =====');
  ['index.html', 'index.standalone.html'].forEach((file) => {
    const html = fs.readFileSync(path.join(ROOT, file), 'utf8');
    const hpAt = html.indexOf('id="hpText"');
    const hammerAt = html.indexOf('id="banHammerBtn"');

    check(file + ': the Ban Hammer chip sits beside the HP bar and starts hidden',
      hpAt > 0 && hammerAt > hpAt && hammerAt - hpAt < 400 &&
      /<button id="banHammerBtn" class="hidden /.test(html));

    check(file + ': it only shows while admin mode is on',
      /b\.classList\.toggle\('hidden', !adminOn\);/.test(html) &&
      /if \(!adminOn\) banHammerEquipped = false;/.test(html) &&
      /function banHammerActive\(\) \{ return adminOn === true && banHammerEquipped === true; \}/.test(html));

    check(file + ': it arms from the chip and takes both mouse and touch clicks',
      /setBanHammerEquipped\(!banHammerEquipped\)/.test(html) &&
      (html.match(/if \(banHammerActive\(\)\) \{ banHammerSwing\(mouseX, mouseY\); return; \}/g) || []).length === 2);

    check(file + ': a bonk drops a hammer there and deals 999999',
      /var BAN_HAMMER_DMG = 999999;/.test(html) &&
      /function banHammerSwing\(x, y\)/.test(html) &&
      /banHammers\.push\(\{ x: Math\.max\(30, Math\.min\(CW - 30, x\)\), y: Math\.max\(40, Math\.min\(GROUND_Y \+ 40, y\)\), t: 0, hit: false \}\);/.test(html) &&
      /dealDamageToDummy\(d, BAN_HAMMER_DMG, 'ban'\);/.test(html) &&
      /dealDamageToMiniBoss\(mb, BAN_HAMMER_DMG, 'ban'\);/.test(html) &&
      /dealDamageToBoss\(BAN_HAMMER_DMG, 'ban', x\);/.test(html) &&
      /createTextParticle\(x, Math\.max\(40, y - 70\), '🔨 BAN! -' \+ BAN_HAMMER_DMG/.test(html));

    check(file + ': it also takes HP off Death and the Sentinels',
      /if \(bossRushDeath && bossRushDeath\.hp > 0 && Math\.abs\(bossRushDeath\.x - x\) < BAN_HAMMER_RADIUS\) \{/.test(html) &&
      /bossRushDeath\.hp -= BAN_HAMMER_DMG; bossRushDeath\.hitFlash = 6;/.test(html) &&
      /if \(sentinel && sentinel\.alive && Math\.abs\(sentinel\.x - x\) < BAN_HAMMER_RADIUS\) dealDamageToSentinel\(BAN_HAMMER_DMG, 'ban'\);/.test(html) &&
      /dealColossalSentinelDamage\(bossRushSentinel1, BAN_HAMMER_DMG, 'ban'\)/.test(html) &&
      /dealColossalSentinelDamage\(bossRushSentinel2, BAN_HAMMER_DMG, 'ban'\)/.test(html) &&
      // The Sentinel's 25% dodge would eat a ban.
      /if \(sentinel\.dodgeCount > 0 && source !== 'ban' && Math\.random\(\) < 0\.25\) \{/.test(html));

    check(file + ': the strike ignores shields, phases and damage reduction',
      /if \(source === 'ban'\) dmg = BAN_HAMMER_DMG;/.test(html) &&
      /if \(mb\.dmgReduction && source !== 'ban'\)/.test(html) &&
      /if \(mb\.type === 'novarites' && mb\.shield > 0 && source !== 'ban'\)/.test(html) &&
      /if \(mb\.type === 'santa' && mb\.phase === 2 && mb\.shieldUp && source !== 'ban'\)/.test(html) &&
      /if \(mb\.type === 'lion_dance' && source !== 'ban' && Math\.abs\(stick\.y - mb\.y\) > 148\)/.test(html) &&
      /if \(mb\.type === 'time_chainer' && mb\.phase === 1 && source !== 'ban'\)/.test(html) &&
      /if \(mb\.phase === 1 && source !== 'ban'\) \{[\s\S]{0,80}PHASE TWO: the mirror cracks/.test(html));

    check(file + ': a bonk costs the admin wallet and never pays it back',
      /function banHammerSeizeAdminWallet\(\)/.test(html) &&
      /if \(banHammerSeized \|\| !adminGranted\) return false;/.test(html) &&
      /var lostPts = Math\.min\(70000, Math\.max\(0, totalPoints\)\);/.test(html) &&
      /var lostBoss = Math\.min\(300, Math\.max\(0, bossPoints\)\);/.test(html) &&
      /var lostEnergy = Math\.min\(300, Math\.max\(0, candy\)\);/.test(html) &&
      /totalPoints -= lostPts; bossPoints -= lostBoss; candy -= lostEnergy;/.test(html) &&
      // The grant is gated on the seizure flag, so toggling admin cannot print it again.
      /if \(!adminGranted && !banHammerSeized\) \{/.test(html) &&
      /var banHammerSeized = localStorage\.getItem\('sm_banHammerSeized'\) === 'true';/.test(html) &&
      /function banHammerImpact\(x, y\) \{\s*\n\s*banHammerSeizeAdminWallet\(\);/.test(html));

    check(file + ': the hammer is updated and drawn by the fight loop',
      /updateSpellTick\(\); updateBanHammer\(\);/.test(html) &&
      /drawSpellFX\(\);\s*drawBanHammer\(\);\s*drawSirFx\(\)/.test(html) &&
      /if \(h\.t > 20\) banHammers\.splice\(i, 1\);/.test(html));
  });
}

  console.log('\n===== ally cards =====');
  ['index.html', 'index.standalone.html'].forEach((file) => {
    const html = fs.readFileSync(path.join(ROOT, file), 'utf8');

    check(file + ': ally cards give two forever slots and a 250 point roll',
      /var ALLY_ROLL_COST = 250, ALLY_DUP_REFUND = 100, ALLY_SLOTS = 2;/.test(html) &&
      /id="allySlotList"/.test(html) && /id="allyRollBtn"/.test(html) &&
      /function rollAllyCard\(\)/.test(html) && /function equipAllyCard\(id\)/.test(html) &&
      /if \(at !== -1\) allySlots\[at\] = null;/.test(html));

    check(file + ': ten allies and five buff cards sit in one roll pool',
      (html.match(/kind: 'ally', name:/g) || []).length >= 10 &&
      (html.match(/kind: 'buff', name:/g) || []).length >= 5 &&
      ['colossal', 'mage', 'ninja', 'knight', 'element', 'robot', 'blaze', 'frostmage', 'cheeseally', 'novariste']
        .every((id) => new RegExp("id: '" + id + "',\\s+kind: 'ally'").test(html)) &&
      /type: 'cold'/.test(html) === false &&
      // 400 tickets: cheese 4 (1%), novariste 2 (0.5%)
      /id: 'cheeseally',[\s\S]{0,220}?weight: 4,/.test(html) &&
      /id: 'novariste',[\s\S]{0,220}?weight: 2,/.test(html) &&
      /function allyTickets\(\)/.test(html));

    check(file + ': a duplicate card refunds 100 points',
      /if \(dup\) totalPoints = totalPoints \+ ALLY_DUP_REFUND;/.test(html) &&
      /if \(owned\.indexOf\(pick\.id\) !== -1\) dup = true;/.test(html) &&
      /refunded \+/.test(html));

    check(file + ': the card screen lists the drop chance of every card',
      /id="allyOdds"/.test(html) && /function allyPctLabel\(id\)/.test(html) &&
      /id: 'novariste',[\s\S]{0,200}?weight: 2,/.test(html) &&
      /function renderAllyCards\(\)/.test(html) &&
      /DROP CHANCES/.test(html));

    check(file + ': an ally card summons a fighter, it does not buff the player',
      // The player multiplier reads buff cards only.
      /function allyBonusTotal\(key\) \{\s*\n\s*var t = 0;\s*\n\s*allyBuffCards\(\)\.forEach/.test(html) &&
      !/allyEquippedCards\(\)\.concat\(allyBuffCards\(\)\)/.test(html) &&
      /function spawnAllyCardFighter\(card, side\)/.test(html) &&
      /type: 'card_ally', cardId: card\.id/.test(html) &&
      /function syncAllyCardFighters\(\)/.test(html) &&
      // One fighter per filled slot at the start of every round, and on an equip.
      /syncAllyCardFighters\(\); \/\/ the two ally-card slots send their fighters out with you/.test(html) &&
      /saveAllySlots\(\);\s*\n\s*syncAllyCardFighters\(\);/.test(html) &&
      // The fighter has its own AI, damage chain and drawing.
      /\} else if \(a\.type === 'card_ally'\) \{/.test(html) &&
      /var cdmg = Math\.round\(cc\.dmg \* \(1 \+ playerLevel \* 0\.02\)\);/.test(html) &&
      /dealColossalSentinelDamage\(nearest, cdmg, 'titan'\)/.test(html) &&
      (html.match(/a\.type === 'card_ally'/g) || []).length >= 3);

    check(file + ': the Novariste ally has the boss power and the boss design',
      // Boss numbers on the card: 4500 HP, 20 contact, star 22, beam 14, nightmare 12.
      /id: 'novariste',[\s\S]{0,200}?hp: 4500, dmg: 20, cd: 95/.test(html) &&
      /function updateNovaAlly\(a\)/.test(html) &&
      /if \(a\.type === 'card_ally' && a\.cardId === 'novariste'\) \{\s*\n\s*\/\/ Novariste is the secret boss himself on your side/.test(html) &&
      // The same three moves, aimed at the enemy.
      /a\.novaState = rot === 1 \? 'stars' : rot === 2 \? 'plasma' : 'nightmare';/.test(html) &&
      /novaAllyHit\(nearest, NOVA_CONTACT_DMG, '#818cf8', '\\u2726'\)/.test(html) &&
      /novaAllyHit\(t, NOVA_STAR_DMG, '#e0e7ff', '\\u2726'\)/.test(html) &&
      /novaAllyHit\(t, NOVA_PLASMA_DMG, '#c7d2fe', '\\u26A1'\)/.test(html) &&
      /novaAllyHit\(t, NOVA_NIGHTMARE_DMG, '#a78bfa', '\\uD83D\\uDE34'\)/.test(html) &&
      // The same shield and second phase.
      /function damageAlly\(a, dmg, color\)/.test(html) &&
      /a\.cardId === 'novariste' && a\.phase === 1 && a\.hp <= 0/.test(html) &&
      /a\.phase = 2; a\.hp = NOVA_PHASE2_HP; a\.maxHp = NOVA_PHASE2_HP; a\.shield = NOVA_SHIELD_MAX;/.test(html) &&
      // The same drawing, shared with the boss body copy.
      /function drawNovaristeBody\(dx, scale, flash\)/.test(html) &&
      /function drawNovaAlly\(a, dx\)/.test(html) &&
      /drawNovaristeBody\(dx, 1\.25, a\.hitFlash > 0\);/.test(html) &&
      (html.match(/drawStar4\(dx \+ 7, GROUND_Y - 90, 7/g) || []).length >= 2);

    check(file + ': the buff cards still reach damage and HP',
      /function allyDmgMult\(\) \{ return 1 \+ allyBonusTotal\('dmg'\); \}/.test(html) &&
      /function allyHpMult\(\) \{ return 1 \+ allyBonusTotal\('hp'\); \}/.test(html) &&
      (html.match(/potionDmgMult\(\) \* allyDmgMult\(\) \*/g) || []).length >= 6 &&
      /potionHpMult\(\) \* allyHpMult\(\) \* skinHpMult\(\)/.test(html));

    check(file + ': the secret code gives every ally card and stays unlisted',
      /'FORRERNYNY20PRO': \{ points: 0, bossPts: 0, allAllies: true, secret: true \}/.test(html) &&
      /function grantAllAllyCards\(\)/.test(html) &&
      /if \(CODE_REWARDS\[k\]\.secret\) continue;/.test(html) &&
      /else if \(reward\.allAllies\) \{/.test(html) &&
      // the update notes must not print the code either
      !/FORRERNYNY20PRO/.test((/var ALLY_UPDATES = \[([\s\S]*?)\n    \];/.exec(html) || [])[1] || '') &&
      /It is not in this list and not in the code list/.test(html));

    check(file + ': the owner code gives every Lion Minigame reward and stays hidden from admins',
      /'OWNERONLY21202219': \{ points: 0, bossPts: 0, lionAll: true, secret: true \}/.test(html) &&
      /if \(CODE_REWARDS\[k\]\.secret\) continue;/.test(html) &&
      (function () {
        const b = /else if \(reward\.lionAll\) \{([\s\S]*?)\n      \} else if/.exec(html);
        const body = b ? b[1] : '';
        return /lionTrials \+= 10;/.test(body) && /lionTokens \+= 5000;/.test(body) &&
          /ownedSkins\['wrathful_lion'\] = true; saveSkins\(\);/.test(body) &&
          /ownedTraits\['wrathful'\] = true; saveOwnedTraits\(\);/.test(body) &&
          /equippedTrait = 'wrathful';/.test(body) &&
          /lionEarlyAccess = LION_EARLY_CODE;/.test(body) &&
          /saveLionRewards\(\);/.test(body);
      })() &&
      !/OWNERONLY21202219/.test((/var ALLY_UPDATES = \[([\s\S]*?)\n    \];/.exec(html) || [])[1] || ''));

    check(file + ': the update screen lists the new things',
      /id="updateBtn"/.test(html) && /id="updateScreen"/.test(html) &&
      /function renderUpdates\(\)/.test(html) &&
      /Ally Cards', 'New screen in character select/.test(html) &&
      /forever allies that fight beside you/.test(html) &&
      /10 new allies', 'Colossal, Mage, Ninja, Knight/.test(html) &&
      /5 buff cards', 'Might, Guard, Fury, Titan and Cosmic/.test(html) &&
      /sm_updateSeen/.test(html));

    check(file + ': the Hide Skin button hides the look and keeps the bonus',
      /id="hideSkinBtn"/.test(html) &&
      /let hideSkin = localStorage\.getItem\('sm_hideSkin'\) === 'true';/.test(html) &&
      /var __skin = hideSkin \? '' : selectedSkin;/.test(html) &&
      /if \(__skin === 'fighter_ghost'\) \{/.test(html) &&
      /hideSkinBtnEl\.addEventListener\('click', function \(\) \{/.test(html) &&
      /hideSkin = !hideSkin;/.test(html) &&
      /function skinDmgMult\(\) \{/.test(html) &&
      /if \(selectedSkin === 'krampus'\) return 1\.4;/.test(html));

    check(file + ': Legacy mode is the oldest game (4 characters, 5 enemy kinds, plain map, minimal menu)',
      /<button id="modeLegacy"[^>]*>🕰️ LEGACY<\/button>/.test(html) &&
      /document\.getElementById\('modeLegacy'\)\.addEventListener\('click', \(\) => selectMode\(gameMode === 'legacy' \? 'normal' : 'legacy'\)\)/.test(html) &&
      /if \(c === 'mage'\) return boughtMage \|\| gameMode === 'legacy';/.test(html) &&
      /var legacyChars = \['fighter', 'soldier', 'super', 'mage'\];/.test(html) &&
      /if \(m === 'legacy'\) bgMode = 'plain';/.test(html) &&
      /legacyBtn\.textContent = on \? '⬅️ BACK TO LATEST' : '🕰️ LEGACY';/.test(html) &&
      /\['menuRecord', 'menuCandyWrap', 'menuRankWrap', 'menuIceChip', 'menuSuperChip', 'deathBestLine', 'buildStamp', 'wheelBtn', 'spellShopBtn', 'allyCardBtn', 'updateBtn', 'menuGuide', 'menuHub', 'menuHubLabel', 'charPrev', 'charNext', 'shopOpenBtn', 'waveEmoji', 'waveCount'\]/.test(html) &&
      /\['modeEasy', 'modeNormal', 'modeHard', 'modeInsane', 'modeBossRush', 'modeDeath', 'modeSandbox', 'modeChristmas'\]/.test(html) &&
      /if \(gameMode === 'legacy'\) \{\n          \/\/ Legacy mode: basic dummies only\. Tank, speed, boss and titan arrive on their own clocks\./.test(html) &&
      /if \(kamikazeTimer >= KAMIKAZE_INTERVAL && gameMode !== 'legacy'\)/.test(html) &&
      /if \(grenaderTimer >= GRENADER_INTERVAL && gameMode !== 'easy' && gameMode !== 'legacy'\)/.test(html) &&
      /if \(gameMode === 'sandbox' \|\| gameMode === 'legacy' \|\| campaignMode \|\| phantomMissionActive\) return;/.test(html) &&
      /if \(gameMode === 'sandbox' \|\| gameMode === 'legacy' \|\| campaignMode \|\| phantomMissionActive \|\| lionFightActive\) return;/.test(html) &&
      /function checkBossSpawn\(\) \{\n      if \(campaignMode/.test(html) &&
      /if \(gameMode === 'legacy'\) return;\n      var spawnedList = \[\];/.test(html) &&
      /if \(gameMode === 'legacy'\) return;\n      if \(typeof allies === 'undefined'\) return;/.test(html));

    check(file + ': Legacy has no shop, no wave, no wall, and the secret Legacy boss + True Fighter',
      /function openShop\(\) \{\n      if \(gameState !== 'playing' \|\| gameMode === 'legacy'\) return;/.test(html) &&
      /if \(e\.key === 'Tab' && gameState === 'playing'\) \{ e\.preventDefault\(\); if \(gameMode !== 'legacy'\) openShop\(\); return; \}/.test(html) &&
      /'shopOpenBtn', 'waveEmoji', 'waveCount'\]/.test(html) &&
      /id="waveEmoji"/.test(html) &&
      /if \(gameMode !== 'legacy'\) \{\n        waveTimer\+\+;/.test(html) &&
      /if \(gameMode !== 'legacy'\) \{\n        for \(var wallI = 0; wallI < 2; wallI\+\+\) \{/.test(html) &&
      /var wallPad = gameMode === 'legacy' \? 12 : 50;/.test(html) &&
      /var LEGACY_MAGE_ENEMIES = \['dummy', 'gunner', 'summoner', 'crossbow', 'tank', 'speed', 'kamikaze', 'necro', 'boss', 'titan'\];/.test(html) &&
      /function legacySecretTrack\(kind\)/.test(html) &&
      /if \(gameMode === 'legacy' && legacySecret\.key && !legacySecret\.bossBeaten\) \{/.test(html) &&
      /type: 'secret_colossal', animTime: 0, vy: 0 \}\);/.test(html) &&
      /hp: 5000, maxHp: 5000/.test(html) &&
      /damagePlayer\(18, '#0891b2', false, true\);/.test(html) &&
      /id="menuLegacyQuestBtn"/.test(html) &&
      /id="menuLegacyQuestBtn"[^>]*>🗝<\/button>/.test(html) &&
      /if \(mb\.type === 'secret_colossal'\) \{ legacySecretWin\(mb\); return; \}/.test(html) &&
      /if \(legacySecret\.key \|\| legacySecret\.bossBeaten\) return;/.test(html) &&
      /id="legacyKeyBox"/.test(html) &&
      /id="legacyKeyBtn"/.test(html) &&
      /id="legacySecretQuest"/.test(html) &&
      /\{ key: 'theLegacy', icon: '🕰️', what: 'Defeat', unit: 'The Legacy',\n        goals: \[1\],\n        names: \['THE LEGACY'\] \}/.test(html) &&
      /boughtTrueFighter = true;/.test(html) &&
      /createTextParticle\(CW \/ 2, 152, '🏆 ACHIEVEMENT: THE LEGACY', '#fde047', 20\);/.test(html) &&
      /createTextParticle\(CW \/ 2, 180, '👊 TRUE FIGHTER UNLOCKED!', '#38bdf8', 20\);/.test(html));

    check(file + ': True Fighter has all requested abilities and is unlocked by The Legacy only',
      /<div id="charTrueFighter"[^>]*onclick="buyChar\('true_fighter'\)"/.test(html) &&
      /id="trueFighterLock"[\s\S]{0,320}BEAT<br>THE LEGACY/.test(html) &&
      /if \(c === 'true_fighter'\) return boughtTrueFighter;/.test(html) &&
      /case 'true_fighter': return 100;/.test(html) &&
      /function performTrueMultiPunch\(\)/.test(html) &&
      /function performTrueSlamKick\(\)/.test(html) &&
      /TRUE_SLAMKICK_DMG = 20, TRUE_SLAMKICK_RADIUS = 130/.test(html) &&
      /function performTrueLaserEye\(\)/.test(html) &&
      /function performTrueRage\(\)/.test(html) &&
      /function performTrueHeal\(\)/.test(html) &&
      /TRUE_HEAL_AMOUNT = 30;/.test(html) &&
      /function performTrueAdaption\(\)/.test(html) &&
      /var pct = mb\.type === 'secret_colossal' \? 0\.35 : 0\.65;/.test(html) &&
      /dealDamageToDummy\(d, Math\.round\(d\.maxHp \* 0\.8\), 'adapt'\)/.test(html) &&
      /dealDamageToBoss\(Math\.round\(boss\.maxHp \* 0\.65\), 'adapt'\)/.test(html) &&
      /mb\.maxHp \* pct \/ \(1 - \(mb\.dmgReduction \|\| 0\)\)/.test(html) &&
      /if \(e\.key\.toLowerCase\(\) === 'r'\) performTrueSlamKick\(\);/.test(html) &&
      /if \(e\.key\.toLowerCase\(\) === 'c'\) performTrueLaserEye\(\);/.test(html) &&
      /if \(e\.key\.toLowerCase\(\) === 'z'\) performTrueRage\(\);/.test(html) &&
      /if \(e\.key\.toLowerCase\(\) === 'x'\) performTrueHeal\(\);/.test(html) &&
      /if \(e\.key\.toLowerCase\(\) === 'f'\) performTrueMultiPunch\(\);/.test(html) &&
      /if \(e\.key === '3'\) performTrueAdaption\(\);/.test(html) &&
      /if \(e\.key === '1'\) performDash\(\);\n        if \(e\.key === '2'\) performSlam\(\);\n        if \(e\.key === '3'\) performTrueAdaption\(\);/.test(html) &&
      /if \(e\.key\.toLowerCase\(\) === 'e'\) toggleHollowLaser\(\);/.test(html));

    check(file + ': True Fighter unlocks pulse, spirit spear and valker at higher adaption levels',
      /TRUE_ADAPT_MAX_LV = 13/.test(html) &&
      /function performTruePulse\(\)/.test(html) &&
      /TRUE_PULSE_CD = 300, TRUE_PULSE_DMG = 20, TRUE_PULSE_RADIUS = 190/.test(html) &&
      /trueNeedLevel\(11, 'G · PULSE'\)/.test(html) &&
      /function performTrueSpiritSpear\(\)/.test(html) &&
      /TRUE_SPEAR_CD = 360, TRUE_SPEAR_DMG = 30, TRUE_SPEAR_RADIUS = 120/.test(html) &&
      /trueNeedLevel\(12, 'V · SPIRIT SPEAR'\)/.test(html) &&
      /function performTrueValker\(\)/.test(html) &&
      /TRUE_VALKER_CD = 600, TRUE_VALKER_DUR = 300, TRUE_VALKER_DMG = 3, TRUE_VALKER_TICK = 6/.test(html) &&
      /trueNeedLevel\(13, '4 · VALker'\)/.test(html) &&
      /if \(e\.key\.toLowerCase\(\) === 'g'\) performTruePulse\(\);/.test(html) &&
      /if \(e\.key\.toLowerCase\(\) === 'v'\) performTrueSpiritSpear\(\);/.test(html) &&
      /if \(e\.key === '4'\) performTrueValker\(\);/.test(html) &&
      /trueHitAll\(stick\.x, TRUE_PULSE_RADIUS, TRUE_PULSE_DMG, 'kick'\)/.test(html) &&
      /trueHitAll\(spx, TRUE_SPEAR_RADIUS, TRUE_SPEAR_DMG, 'kick'\)/.test(html) &&
      /trueHitAll\(stick\.x, CW \* 2, TRUE_VALKER_DMG, 'adapt'\)/.test(html));

    check(file + ': Campaign has Character Info for Fighter, Soldier and Super',
      /id="campInfoSection"/.test(html) &&
      /id="campInfoFighterBtn"/.test(html) && /id="campInfoFighter"/.test(html) &&
      /id="campInfoSoldierBtn"/.test(html) && /id="campInfoSoldier"/.test(html) &&
      /id="campInfoSuperBtn"/.test(html) && /id="campInfoSuper"/.test(html) &&
      /bindCampInfo\('campInfoFighterBtn', 'campInfoFighter'\)/.test(html) &&
      /bindCampInfo\('campInfoSoldierBtn', 'campInfoSoldier'\)/.test(html) &&
      /bindCampInfo\('campInfoSuperBtn', 'campInfoSuper'\)/.test(html) &&
      /id="campInfoMageBtn"/.test(html) && /id="campInfoMage"/.test(html) &&
      /id="campInfoNinjaBtn"/.test(html) && /id="campInfoNinja"/.test(html) &&
      /bindCampInfo\('campInfoMageBtn', 'campInfoMage'\)/.test(html) &&
      /bindCampInfo\('campInfoNinjaBtn', 'campInfoNinja'\)/.test(html) &&
      /He was seen as a failure\. But he did not stay one\./.test(html) &&
      /unlimited cheese\? Well, that is his favorite\./.test(html) &&
      /He was born with a curse or a blessing/.test(html) &&
      /Wishing to be a hero, he joined the army/.test(html) &&
      /his adaption made him into a super stickman/.test(html));

    check(file + ': Lion Dance click minigame has circle, bar, percent and heal rules',
      /id="lionMiniScreen"/.test(html) && /id="lionShopBtn"/.test(html) &&
      /id="lionMiniCanvas"/.test(html) && /id="lionMiniHealBtn"/.test(html) &&
      /var LION_MINI_HP = 95000, LION_MINI_PLAYER_HP = 1000, LION_MINI_FAIL_DMG = 100;/.test(html) &&
      /var LION_MINI_HIT_DMG = 1000, LION_MINI_PERCENT_DMG = 20000, LION_MINI_HEAL = 5000;/.test(html) &&
      /var LION_MINI_HITS_NEED = 5, LION_MINI_PCT_TIME = 30, LION_MINI_PCT_DECAY = 4, LION_MINI_PCT_STEP = 2;/.test(html) &&
      /var LION_MINI_CIRCLE_WIN = 11, LION_MINI_CIRCLE_MISS = 14;/.test(html) &&
      /var LION_MINI_LCX = 260, LION_MINI_LCY = 112, LION_MINI_RING = 90;/.test(html) &&
      /g.strokeStyle = '#f8fafc'; g.lineWidth = 8;/.test(html) &&
      /for \(var i = 0; i < 5; i\+\+\) \{ lionMiniSeq\.push\('circle'\); lionMiniSeq\.push\('bar'\); \}/.test(html) &&
      /lionMiniSeq\.push\('percent'\); lionMiniSeq\.push\('circle'\); lionMiniSeq\.push\('bar'\); lionMiniSeq\.push\('percent'\);/.test(html) &&
      /Math\.abs\(lionMiniOuterR - LION_MINI_RING\) <= LION_MINI_CIRCLE_WIN/.test(html) &&
      /if \(lionMiniOuterR <= LION_MINI_RING - LION_MINI_CIRCLE_MISS\) lionMiniFail\('TOO SLOW'\);/.test(html) &&
      /var LION_MINI_BAR_X0 = 70, LION_MINI_BAR_X1 = 450, LION_MINI_GREEN_W = 48;/.test(html) &&
      /lionMiniBarSpeed = 380 \+ lionMiniHits \* 32;/.test(html) &&
      /if \(lionMiniBarStick >= lionMiniGreenX && lionMiniBarStick <= lionMiniGreenX \+ LION_MINI_GREEN_W\) lionMiniBarSuccess\(\);/.test(html) &&
      /lionMiniPct = Math\.min\(100, lionMiniPct \+ LION_MINI_PCT_STEP\);/.test(html) &&
      /if \(lionMiniPctTime >= LION_MINI_PCT_TIME\) lionMiniFail\('TIME UP'\);/.test(html) &&
      /lionMiniLionHp = Math\.min\(LION_MINI_HP, lionMiniLionHp \+ LION_MINI_HEAL\);/.test(html) &&
      /lionMiniPlayerHp = LION_MINI_PLAYER_HP; lionMiniHealedThisBreak = true;/.test(html) &&
      /lionMiniPlayerHp = Math\.max\(0, lionMiniPlayerHp - LION_MINI_FAIL_DMG\);/.test(html) &&
      /if \(lionMiniSeq\[lionMiniIdx\] === 'bar'\) \{\s*lionMiniSetMsg[^\n]*\n\s*return;\s*\}/.test(html));

    check(file + ': beating the Lion opens the minigame and a win rolls one of five rewards',
      /if \(gameMode !== 'sandbox'\) setTimeout\(function \(\) \{ if \(gameState === 'playing' \|\| gameState === 'gameover'\) startLionMini\(\); \}, 1200\);/.test(html) &&
      /var LION_REWARD_TRIAL = 50, LION_REWARD_TOKENS = 80, LION_REWARD_SKIN = 90, LION_REWARD_TRAIT = 99;/.test(html) &&
      /if \(roll < LION_REWARD_TRIAL\)/.test(html) &&
      /else if \(roll < LION_REWARD_TOKENS\)/.test(html) &&
      /else if \(roll < LION_REWARD_SKIN\)/.test(html) &&
      /else if \(roll < LION_REWARD_TRAIT\)/.test(html) &&
      /var LION_EARLY_CODE = 'unformer rehap 6\/5';/.test(html) &&
      /lionTrials \+= 1;/.test(html) &&
      /var LION_TOKENS_AMOUNT = 500, LION_TRIAL_HEAL_PCT = 0\.3, LION_TRIAL_DMG_PCT = 0\.1;/.test(html) &&
      /lionTokens \+= LION_TOKENS_AMOUNT;/.test(html) &&
      /ownedSkins\['wrathful_lion'\] = true; saveSkins\(\);/.test(html) &&
      /ownedTraits\['wrathful'\] = true; saveOwnedTraits\(\);/.test(html) &&
      /lionEarlyAccess = LION_EARLY_CODE;/.test(html) &&
      /if \(rw\) rw\.textContent = lionGrantReward\(\);/.test(html) &&
      /if \(retryBtn\) retryBtn\.classList\.add\('hidden'\);/.test(html) &&
      /if \(retryBtn\) retryBtn\.classList\.remove\('hidden'\);/.test(html));

    check(file + ': Lion Trial heals 30% HP and deals 10% HP to all enemies in a match',
      /id="trialBtn"/.test(html) && /id="trialCount"/.test(html) &&
      /if \(e\.key\.toLowerCase\(\) === 't'\) useLionTrial\(\);/.test(html) &&
      /playerHP = Math\.min\(PLAYER_MAX_HP_CURRENT, playerHP \+ healed\);/.test(html) &&
      /function lionTrialHitAll\(pct\)/.test(html) &&
      /dealDamageToDummy\(t, sliceOf\(t\), 'zenith'\)/.test(html) &&
      /lionTrialHitAll\(LION_TRIAL_DMG_PCT\);/.test(html) &&
      /if \(trialBtn\) trialBtn\.addEventListener\('click', function \(e\) \{ e\.stopPropagation\(\); useLionTrial\(\); \}\);/.test(html));

    check(file + ': Wrathful Lion skin is a 7-character skin with x3 ATK, x2 SPD, x1.5 HP and x4 trait',
      /id: 'wrathful_lion', char: 'fighter', name: 'Wrathful Lion', emoji: '🦁', cost: 0, lionOnly: true/.test(html) &&
      /var WRATHFUL_CHARS = \['fighter', 'super', 'hyper', 'ultra', 'taoist', 'wanderer', 'true_fighter'\];/.test(html) &&
      /function wrathfulOn\(\) \{ return selectedSkin === 'wrathful_lion' && wrathfulAllowed\(\); \}/.test(html) &&
      /if \(wrathfulOn\(\)\) return 3;/.test(html) &&
      /\* \(wrathfulOn\(\) \? 2 : 1\) \* spellRageSpeedMult\(\); \}/.test(html) &&
      /\(selectedSkin === 'wrathful_lion' && wrathfulAllowed\(\) \? 1\.5 : 1\); \}/.test(html) &&
      /if \(t && wrathfulOn\(\)\) mult = Math\.round\(mult \* 4 \* 100\) \/ 100;/.test(html) &&
      /else if \(__skin === 'wrathful_lion' && wrathfulOn\(\)\) \{/.test(html) &&
      /\/\/ --- SUN BEHIND THE FIGURE ---/.test(html) &&
      /\/\/ --- ARMOUR \(drawn over the sun and the stick\) ---/.test(html) &&
      /\/\/ Helmet: a steel dome with a gold rim, a dark T-visor and a red crest\./.test(html) &&
      /\/\/ Cuirass \(chest plate\): broad shoulders, narrow waist/.test(html) &&
      /\/\/ Pauldrons \(layered shoulder plates\)/.test(html) &&
      /\/Mane: twelve fire tufts/.test(html) === false &&
      /id: 'wrathful', name: 'Wrathful', emoji: '🦁', rarity: 'godly', weight: 0, mult: 6\.0/.test(html) &&
      /if \(selectedSkin === sk\.id\) \{ selectedSkin = ''; saveSkins\(\); \}\s*else if \(ownedSkins\[sk\.id\]\) \{\s*if \(sk\.lionOnly && !wrathfulAllowed\(\)\)/.test(html));

    check(file + ': Lion Shop trades tokens for 200 points, 20 boss points and buffs',
      /id="lionShopScreen"/.test(html) && /id="lionBuyPoints"/.test(html) && /id="lionBuyBoss"/.test(html) &&
      /id="lionUpgHp"/.test(html) && /id="lionUpgDmg"/.test(html) && /id="lionUpgSpd"/.test(html) &&
      /id="lionShopClose"/.test(html) && /id="lionShopTokens"/.test(html) &&
      /var LION_SHOP_POINTS_COST = 100, LION_SHOP_POINTS_GAIN = 200;/.test(html) &&
      /var LION_SHOP_BOSS_COST = 200, LION_SHOP_BOSS_GAIN = 20;/.test(html) &&
      /var LION_SHOP_UPG_COSTS = \{ maxHp: 100, damage: 150, speed: 120 \};/.test(html) &&
      /grantPoints\(LION_SHOP_POINTS_GAIN\);/.test(html) &&
      /bossPoints \+= LION_SHOP_BOSS_GAIN; savePoints\(\);/.test(html) &&
      /shopUpgrades\[key\]\+\+; saveUpgrades\(\);/.test(html));
  });

  console.log('\n' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
