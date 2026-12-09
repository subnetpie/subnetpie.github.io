import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createMachine} from './test-support/headless.mjs';
import {createKeyboardPaste, prepareKeyboardPaste, cancelPasteOnReset, createStatusScroller} from './keyboard_paste.js';
import {createKeyboardInput} from './keyboard_input.js';

test('normalizes Monitor line endings and tabs without changing case, quotes or final Return', () => {
  assert.equal(prepareKeyboardPaste('10\tPRINT "Hello"\r\n20 END\rLIST\n'), '10    PRINT "Hello"\r20 END\rLIST\r');
  assert.equal(prepareKeyboardPaste('1050G'), '1050G');
  assert.equal(prepareKeyboardPaste('1050G', true), '1050G\r');
  assert.equal(prepareKeyboardPaste('1050G\n', true), '1050G\r');
  assert.throws(() => prepareKeyboardPaste('PRINT “bad”'), /U\+201C/);
  assert.throws(() => prepareKeyboardPaste(''), /first/);
  assert.throws(() => prepareKeyboardPaste('a'.repeat(65537)), /65,536/);
});

test('does not overwrite the strobe, acknowledges each key, and waits after Return', () => {
  let ready = false, released = 0;
  const keys = [], status = [];
  const q = createKeyboardPaste({pending:()=>!ready,
    press(c){keys.push(c);ready=false;}, release(){released++;}, onStatus:s=>status.push(s)});
  q.start('A\nB');
  q.tick(25); assert.deepEqual(keys, []);
  ready = true; q.tick(16); q.tick(25); assert.deepEqual(keys, [65]); assert.equal(released, 0);
  ready = true; q.tick(16); assert.deepEqual(keys, [65, 13]); assert.equal(released, 1);
  ready = true; q.tick(16); for(let i=0;i<3;i++)q.tick(25);
  assert.deepEqual(keys, [65, 13]); assert.equal(released, 2);
  q.tick(25); assert.deepEqual(keys, [65, 13, 66]);
  assert.equal(status.at(-1).phase, 'Giving the prompt time to process Return');
  q.setPaused(true);
  ready = true; q.tick(16); assert.equal(status.at(-1).phase, 'Emulator paused');
  q.setPaused(false);
  q.tick(16);
  const {state,sent,accepted,returns,total} = status.at(-1);
  assert.deepEqual({state,sent,accepted,returns,total},{state:'done',sent:3,accepted:3,returns:1,total:3});
  assert.equal(released, 3);
});

test('manual keys and reset cancel unsent paste without swallowing the manual key', () => {
  const {board,joystick} = createMachine();
  const keyboard = board.keyboard, adb = board.memory.adb;
  const status = [];
  const q = createKeyboardPaste({pending:()=>adb.keyStrobe,
    press:c=>keyboard.pressAscii(c), release:()=>keyboard.key_up(), onStatus:s=>status.push(s.state)});
  const input = createKeyboardInput(keyboard, adb, joystick, q.cancel);
  cancelPasteOnReset(board,q);
  q.start('ABC'); q.tick(16);
  input.press('host:KeyZ', 90);
  assert.equal(adb.readKeyData(), 0xDA); assert.equal(adb.anyKeyDown, true);
  adb.clearKeyStrobe(); q.tick(16); assert.equal(adb.readKeyData(), 90);
  input.release('host:KeyZ');
  q.start('DEF'); q.tick(16); board.reset(true);
  assert.deepEqual(status.filter(s=>s!=='progress'), ['started','cancelled','started','cancelled']);
  assert.equal(adb.keyStrobe, false);
});

test('ROM 03 accepts pasted Applesoft program and Monitor code through keyboard strobes', () => {
  const {board} = createMachine();
  const k = board.keyboard, adb = board.memory.adb;
  const memory = board.memory;
  for(let i=0;i<170;i++)board.clock(28000);
  Object.assign(board.cpu.register,{pc:0xe000,pb:0,db:0,d:0,s:0x1ff,p:0x34,e:true});
  for(let i=0;i<35;i++)board.clock(28000);
  const states=[];
  const q = createKeyboardPaste({pending:()=>adb.keyStrobe,
    press:c=>k.pressAscii(c), release:()=>k.key_up(), onStatus:s=>states.push(s.state)});
  q.start('10 PRINT "PASTE OK"\nRUN\n');
  for(let i=0;i<120;i++){board.clock(28000);q.tick(10);}
  assert.equal(states.at(-1),'done','Applesoft consumed the whole program: '+JSON.stringify(board.cpu.register)+' '+adb.readKeyData());
  const rows=Array.from({length:24},(_,row)=>Array.from({length:40},(_,x)=>
    String.fromCharCode(memory.read(0x400+((row&7)<<7)+40*(row>>3)+x)&0x7f)).join(''));
  assert.ok(rows.some(line=>line.trim()==='PASTE OK'),rows.join('\n'));
  q.start('CALL -151\n1000: 01 00 04 00\n1004: 09 0D 36 33\n1050: A9 27 8D 00 12 60\n1050G', true);
  for(let i=0;i<240;i++){board.clock(28000);q.tick(10);}
  assert.equal(states.at(-1),'done','Monitor consumed the whole listing');
  assert.deepEqual(Array.from({length:8},(_,i)=>memory.read(0x1000+i)),[1,0,4,0,9,13,54,51]);
  assert.equal(memory.read(0x1200),0x27,'Monitor ran the pasted code at $1050');
});


test('the status scroller moves overflow, pauses for a swipe and reaches the full end', () => {
  let time = 100, callback, motion = {matches:false};
  const events = new Map();
  const view = {scrollLeft:0,scrollWidth:120,clientWidth:100,
    addEventListener:(type,fn)=>events.set(type,fn)};
  const host = {performance:{now:()=>time},matchMedia:()=>motion,
    setInterval:fn=>{callback=fn;return 1;},clearInterval:()=>{callback=null;}};
  const scroll = createStatusScroller(view,host,()=>true);
  scroll.show(true);
  callback(); assert.equal(view.scrollLeft,0);
  time=1200; callback(); assert.equal(view.scrollLeft,2);
  events.get('pointerdown')(); view.scrollLeft=11;
  time=1500; callback(); assert.equal(view.scrollLeft,11);
  time=4000; for(let i=0;i<5;i++)callback(); assert.equal(view.scrollLeft,20);
  motion.matches=true; time=7000; callback(); assert.equal(view.scrollLeft,20);
  motion.matches=false; callback(); assert.equal(view.scrollLeft,0);
  view.scrollWidth=100; time=9000; callback(); assert.equal(view.scrollLeft,0);
  scroll.hide(); assert.equal(callback,null);
});
