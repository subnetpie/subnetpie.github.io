import {parseMonitorHex, writeMonitorHex, displayHexAddress} from "./monitor_paste.js?v=20261209-paste2";

const MAX_CHARS = 65536;
const RETURN_PAUSE_MS = 100;

export function prepareKeyboardPaste(text, appendReturn = false) {
  // Textareas normalize CRLF themselves, but also accept plain Monitor dumps
  // from other platforms. Keep ASCII case, quotes and intentional empty lines.
  let result = text.replace(/\r\n?|\n/g, '\r').replace(/\t/g, '    ');
  const invalid = result.match(/[^\x20-\x7e\r]/u)?.[0];
  if (invalid) {
    const code = invalid.codePointAt(0).toString(16).toUpperCase().padStart(4, '0');
    throw new Error(`Apple II keyboard input needs plain ASCII. Replace ${JSON.stringify(invalid)} (U+${code}) and try again.`);
  }
  if (!result.length) throw new Error('Paste some text first.');
  if (appendReturn && !result.endsWith('\r')) result += '\r';
  if (result.length > MAX_CHARS) throw new Error('Paste no more than 65,536 characters at a time.');
  return result;
}

// At most one key per emulation slice. Never overwrite an unread $C000
// latch, and leave the key down until the guest clears its strobe.
export function createKeyboardPaste({pending, press, release, onStatus = () => {}}) {
  let text = '', sent = 0, accepted = 0, returns = 0, returnTotal = 0;
  let down = false, delay = 0, elapsed = 0, nextReport = 0, paused = false;
  const snapshot = (state, phase = '') => ({state, phase, sent, accepted, returns,
    returnTotal, total:text.length, elapsed, endsWithReturn:text.endsWith('\r')});
  function report(phase, force = false) {
    if (!force && elapsed < nextReport) return;
    nextReport = elapsed + 120;
    onStatus(snapshot('progress', phase));
  }
  function finish(state) {
    if (down) release();
    down = false;
    const status = snapshot(state);
    text = '';
    onStatus(status);
  }
  function cancel() {
    if (text) finish('cancelled');
  }
  function start(value, appendReturn) {
    const next = prepareKeyboardPaste(value, appendReturn);
    cancel();
    text = next;
    sent = accepted = returns = delay = elapsed = nextReport = 0;
    returnTotal = (text.match(/\r/g) ?? []).length;
    paused = false;
    onStatus(snapshot('started', 'Waiting for the guest keyboard'));
  }
  function setPaused(value) {
    paused = value;
    if (text) report(paused ? 'Emulator paused' : 'Waiting for the guest keyboard', true);
  }
  function tick(elapsedMs) {
    if (!text || paused) return;
    elapsed += elapsedMs;
    if (pending()) {
      report('Waiting for the guest keyboard');
      return;
    }
    if (down) {
      down = false;
      accepted++;
      release();
      const isReturn = text.charCodeAt(sent - 1) === 13;
      if (isReturn) returns++;
      if (sent === text.length) return finish('done');
      if (isReturn) {
        delay = RETURN_PAUSE_MS;
        report('Giving the prompt time to process Return', true);
        return;
      }
    }
    delay = Math.max(0, delay - elapsedMs);
    if (delay) return;
    press(text.charCodeAt(sent++));
    down = true;
    report('Sending keystrokes');
  }
  return {start, tick, cancel, setPaused};
}

// Scroll real, selectable text, rather than replacing any of it with an
// ellipsis. Input changes do not rewind an in-progress scroll.
export function createStatusScroller(viewport, host, isVisible) {
  let timer = null, waitUntil = 0;
  const motion = host.matchMedia?.('(prefers-reduced-motion: reduce)');
  const now = () => host.performance.now();
  const pause = () => { waitUntil = now()+2400; };
  ['pointerdown','pointerup','pointercancel','wheel','keydown','focus'].forEach(type =>
    viewport.addEventListener(type,pause,{passive:true}));
  return {
    show(reset = false) {
      if (reset) { viewport.scrollLeft = 0; waitUntil = now()+1100; }
      timer ??= host.setInterval(() => {
        if (!isVisible() || motion?.matches || now() < waitUntil) return;
        const end = viewport.scrollWidth - viewport.clientWidth;
        if (end <= 1) return;
        if (viewport.scrollLeft >= end - 0.5) {
          viewport.scrollLeft = 0;
          waitUntil = now()+1100;
        } else {
          viewport.scrollLeft = Math.min(end,viewport.scrollLeft+2);
          if (viewport.scrollLeft >= end - 0.5) waitUntil = now()+2200;
        }
      }, 45);
    },
    hide() {
      if (timer !== null) host.clearInterval(timer);
      timer = null;
    }
  };
}

// The existing machine configuration wraps the Motherboard prototype. Call
// its current reset implementation, even if that wrapper is installed later.
export function cancelPasteOnReset(board, queue) {
  const machine = Object.getPrototypeOf(board);
  board.reset = (...args) => {
    queue.reset ? queue.reset() : queue.cancel();
    return machine.reset.apply(board, args);
  };
}

export function attachKeyboardPaste({board, running, pause, resume, doc = document, host = window}) {
  const get = id => doc.getElementById(id);
  const dialog = get('pasteDialog');
  const editor = get('pasteInput');
  const send = get('pasteSend');
  const error = get('pasteError');
  const hud = get('pasteHud');
  const progress = get('pasteProgress');
  const stop = get('pasteStop'), continueButton = get('pasteResume'), dismiss = get('pasteDismiss');
  const viewport = get('pasteStatusViewport');
  const adb = board.iigsEnabled ? board.memory.adb : null;
  const ticker = createStatusScroller(viewport,host,()=>!doc.hidden && !hud.hidden);
  let loaded = null, typing = false;
  function show(status, {fresh = false, active = false, needsResume = false} = {}) {
    hud.hidden = false;
    stop.hidden = !active;
    continueButton.hidden = !needsResume;
    dismiss.hidden = active && !needsResume;
    if (progress.textContent !== status) progress.textContent = status;
    ticker.show(fresh);
  }
  function showLoad(fresh = false) {
    if (!loaded) return;
    const {plan, milliseconds} = loaded;
    const segments = plan.ranges.map(({start,end})=>
      start===end ? displayHexAddress(start) : `${displayHexAddress(start)}–${displayHexAddress(end)}`).join(', ');
    const entry = plan.entry === null ? 'No commands run.' : `Ignored ${plan.entry.toString(16).toUpperCase()}G; not run.`;
    show(`Fast load complete: ${plan.records.size} bytes from ${plan.recordCount} records in ${milliseconds.toFixed(1)} ms · Main RAM: ${segments} · ${entry} ${running() ? 'Emulator running.' : 'Emulator paused.'}`,
      {fresh, needsResume:!running()});
  }
  const queue = createKeyboardPaste({
    pending: () => adb ? adb.keyStrobe : !!(board.keyboard.key & 0x80),
    press: value => board.keyboard.pressAscii(value),
    release: () => board.keyboard.key_up(),
    onStatus({state, phase, sent, accepted, returns, returnTotal, total, elapsed, endsWithReturn}) {
      typing = state === 'started' || state === 'progress';
      if (state === 'started') loaded = null;
      const summary = `${accepted}/${total} characters accepted · ${returns}/${returnTotal} Returns accepted · ${(elapsed/1000).toFixed(1)} s active`;
      let status;
      if (typing) status = `Typing: ${summary} · ${phase}.`;
      else if (state === 'done') status = `Typing complete: ${summary}.${endsWithReturn ? '' : ' No Return sent after the last line.'}`;
      else status = `Typing stopped: ${summary} · ${total-sent} unsent characters discarded.`;
      show(status,{fresh:state==='started',active:typing,needsResume:typing && !running()});
    }
  });
  const sizeDialog = () => {
    const vv = host.visualViewport;
    if (!dialog.open || !vv) return;
    dialog.style.setProperty('--paste-top', `${Math.max(0, vv.offsetTop)}px`);
    dialog.style.setProperty('--paste-height', `${vv.height}px`);
  };
  get('buttonPaste').addEventListener('click', () => {
    if (dialog.open) return;
    error.textContent = '';
    dialog.showModal();
    sizeDialog();
    editor.focus();
  });
  editor.addEventListener('input', () => { error.textContent = ''; });
  host.visualViewport?.addEventListener('resize', sizeDialog);
  host.visualViewport?.addEventListener('scroll', sizeDialog);
  send.addEventListener('click', () => {
    if (!running()) {
      error.textContent = 'Resume the emulator before sending text.';
      return;
    }
    try {
      queue.start(editor.value, get('pasteReturn').checked);
      editor.value = '';
      dialog.close();
    } catch (err) { error.textContent = err.message; }
  });
  get('pasteLoadHex').addEventListener('click', () => {
    try {
      const plan = parseMonitorHex(editor.value);
      queue.cancel();
      pause();
      const begin = host.performance.now();
      writeMonitorHex(board,plan);
      loaded = {plan,milliseconds:host.performance.now()-begin};
      showLoad(true);
      editor.value = '';
      dialog.close();
    } catch (err) { error.textContent = err.message; }
  });
  stop.addEventListener('click', queue.cancel);
  continueButton.addEventListener('click', resume);
  dismiss.addEventListener('click', () => {
    if (typing) queue.cancel();
    hud.hidden = true;
    loaded = null;
    ticker.hide();
  });
  return {...queue,
    machineState(isRunning) {
      queue.setPaused(!isRunning);
      showLoad();
    },
    reset() {
      queue.cancel();
      if (loaded) {
        loaded = null;
        show('Emulator reset. Reload the hex listing if you still need it.',{fresh:true});
      }
    }
  };
}
