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
  let text = '', sent = 0, down = false, delay = 0;
  function finish(state) {
    if (down) release();
    down = false;
    const status = {state, sent, total:text.length};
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
    sent = 0;
    delay = 0;
    onStatus({state:'started', sent, total:text.length});
  }
  function tick(elapsedMs) {
    if (!text || pending()) return;
    if (down) {
      down = false;
      release();
      if (sent === text.length) return finish('done');
      if (text.charCodeAt(sent - 1) === 13) {
        delay = RETURN_PAUSE_MS;
        return;
      }
    }
    delay = Math.max(0, delay - elapsedMs);
    if (delay) return;
    press(text.charCodeAt(sent++));
    down = true;
    if (sent % 16 === 0) onStatus({state:'progress', sent, total:text.length});
  }
  return {start, tick, cancel};
}

// The existing machine configuration wraps the Motherboard prototype. Call
// its current reset implementation, even if that wrapper is installed later.
export function cancelPasteOnReset(board, queue) {
  const machine = Object.getPrototypeOf(board);
  board.reset = (...args) => {
    queue.cancel();
    return machine.reset.apply(board, args);
  };
}

export function attachKeyboardPaste({board, running, doc = document, host = window}) {
  const get = id => doc.getElementById(id);
  const dialog = get('pasteDialog');
  const editor = get('pasteInput');
  const send = get('pasteSend');
  const error = get('pasteError');
  const hud = get('pasteHud');
  const progress = get('pasteProgress');
  const stop = get('pasteStop');
  const adb = board.iigsEnabled ? board.memory.adb : null;
  let hideTimer;
  const queue = createKeyboardPaste({
    pending: () => adb ? adb.keyStrobe : !!(board.keyboard.key & 0x80),
    press: value => board.keyboard.pressAscii(value),
    release: () => board.keyboard.key_up(),
    onStatus({state, sent, total}) {
      host.clearTimeout(hideTimer);
      hud.hidden = false;
      const active = state === 'started' || state === 'progress';
      stop.hidden = !active;
      progress.textContent = active ? `Pasting ${sent} / ${total}…` :
        state === 'done' ? `Paste complete (${total} characters).` : 'Paste stopped.';
      if (!active) hideTimer = host.setTimeout(() => { hud.hidden = true; }, 2200);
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
  stop.addEventListener('click', queue.cancel);
  return queue;
}
