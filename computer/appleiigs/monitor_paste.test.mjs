import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createMachine} from './test-support/headless.mjs';
import {parseMonitorHex, writeMonitorHex} from './monitor_paste.js';

test('accepts stock Monitor syntax, ignores wrapper commands and reports sparse ranges', () => {
  const plan=parseMonitorHex('Animated Boulder v0.25\r\nCALL -151\n\n*1000: 01 00 04 00\n1004: 09 0d ; vectors\n1050: a9 27 8d 00 12 60\n1050G\n');
  assert.equal(plan.records.size,12);
  assert.equal(plan.recordCount,3);
  assert.equal(plan.skipped,3);
  assert.equal(plan.entry,0x1050);
  assert.deepEqual(plan.ranges,[{start:0x1000,end:0x1005},{start:0x1050,end:0x1055}]);
});
test('rejects unsafe, ambiguous, or non-hex listings before any RAM write', () => {
  for (const text of [
    '1000: 12\nC000: 13', 'BFFF: FF 01', '01FF: FF', '1000: 12\n1000: 13',
    '1000: 12 GG', '10 PRINT "HELLO"', '1050G\n1000: AA', '1000: 00\n1050G\n1001: 01',
    '1000: AA\n2000.2FFF', '10000: FF', '00016000: FF', '0000C000: FF', '0000006000: FF'
  ]) assert.throws(()=>parseMonitorHex(text),{message:/No bytes loaded/},text);
});
for (const model of ['iigs','iie']) {
  test(`writes exact main RAM, not aux RAM or CPU/input state on ${model}`, () => {
    const {board}=createMachine(model);
    const compat=board.legacyMemory;
    compat.aux_write=true;
    compat.dms_80store=true;
    compat.dms_page2=true;
    compat.dms_hires=true;
    const main=board.iigsEnabled?board.memory.ram:compat._main;
    const aux=board.iigsEnabled?board.memory.ram.subarray(0x10000):compat._aux;
    main[0x1200]=0x88;aux[0x1000]=0x55;aux[0x2000]=0x66;
    board.keyboard.pressAscii(88);
    const register=JSON.stringify(board.cpu.register), cycles=board.cycles;
    writeMonitorHex(board,parseMonitorHex('1000: 01 00 04 00\n1050: A9 27 8D 00 12 60\n2000: AB\nB000: 20\n1050G'));
    assert.deepEqual([...main.slice(0x1000,0x1004)],[1,0,4,0]);
    assert.equal(main[0x1200],0x88,'never executes pasted code');
    assert.equal(main[0x2000],0xab);assert.equal(main[0xb000],0x20);
    assert.equal(aux[0x1000],0x55);assert.equal(aux[0x2000],0x66);
    assert.ok(compat.aux_write && compat.dms_80store);
    assert.equal(JSON.stringify(board.cpu.register),register);assert.equal(board.cycles,cycles);
    assert.equal(board.keyboard.key,0xd8,'no keyboard input injected');
  });
}

test('loads an 8 KB background dump addressed with padded lowercase hex', () => {
  const expected = Uint8Array.from({length:0x2000}, (_,i) => (i * 73 + (i >>> 8)) & 255);
  expected.set([0x00,0x7c,0x03,0x00,0x70,0x7f,0x7f,0x00,0x1c,0x00,0x00,0x00,0x20,0x00,0x02,0x00]);
  expected.set([0xaa,0x57,0x2a,0x55,0x2a,0x55,0x2a,0x55,0xff,0xff,0xff,0xff,0xff,0xff,0xff,0xff],0x1ff0);
  const dump = Array.from({length:512}, (_,i) => {
    const start = i*16;
    return (0x6000+start).toString(16).padStart(8,'0')+': ' +
      Array.from(expected.subarray(start,start+16),b=>b.toString(16).padStart(2,'0')).join(' ');
  }).join('\r\n');
  const plan = parseMonitorHex(dump);
  assert.deepEqual(plan.ranges,[{start:0x6000,end:0x7fff}]);
  const {board}=createMachine('iigs');
  const main=board.memory.ram;
  main[0x5fff]=0x55;main[0x8000]=0xaa;
  writeMonitorHex(board,plan);
  assert.deepEqual(main.slice(0x6000,0x8000),expected);
  assert.equal(main[0x5fff],0x55);
  assert.equal(main[0x8000],0xaa);
});
