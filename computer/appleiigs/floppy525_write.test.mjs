import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createMachine} from './test-support/headless.mjs';
import {decodeMedia} from './media.js';
import {fixture} from './test-support/woz-fixture.mjs';

const size=143360, track=17, slot=8, offset=(track*16+slot)*256;
const sector=Uint8Array.from({length:256},(_,i)=>(i*157+(i>>3))&255);
const source=new Uint8Array(size);
source.set(sector,offset);
const writeField=(drive, bytes, raw=source) => {
  const field=drive.sector_62encode(raw,track,slot);
  return field.slice(field.findIndex((v,i)=>v===0xd5&&field[i+1]===0xaa&&field[i+2]===0xad)).slice(0,bytes);
};
function begin(board, head=track, pos=33) {
  const {memory,floppy525}=board;
  const disk=floppy525._active_disk;
  disk.head_pos=head*4;disk.medium.set_head_pos(disk.head_pos);
  disk.medium.byte_pos=slot*disk.medium.track_bytes[head].length/16+pos;
  memory.read(0xc0e9);
  memory.read(0xc0ed);
  memory.write(0xc0ef,0xff);
  memory.read(0xc0ec);
}
function transmit(board,bytes) {
  for(const v of bytes) {
    board.memory.write(0xc0ed,v);
    board.memory.read(0xc0ec);
  }
}

test('DSK protection status, sector write, readback, and independent snapshot',()=>{
  const {board}=createMachine();
  const f=board.floppy525;
  const blank=new Uint8Array(size);
  f.load_disk(0,'test.dsk',blank);
  board.memory.read(0xc0e9);board.memory.read(0xc0ed);
  assert.ok(board.memory.read(0xc0ee)&0x80);
  begin(board);transmit(board,writeField(f,349));board.memory.read(0xc0ee);
  assert.deepEqual(f.exportDisk(0),blank);
  assert.equal(f.setWriteProtected(0,false),true);
  board.memory.read(0xc0ed);
  assert.equal(board.memory.read(0xc0ee)&0x80,0);
  begin(board);transmit(board,writeField(f,349));board.memory.read(0xc0ee);
  assert.deepEqual(f.exportDisk(0),source);
  assert.equal(f._disks[0].medium.dirty,true);
  assert.ok(!blank.some(Boolean),'original input buffer untouched');
  const saved=f.exportDisk(0);saved.fill(0);
  assert.deepEqual(f.exportDisk(0),source);
  const medium=f._disks[0].medium;
  const stride=medium.track_bytes[track].length/16;
  assert.deepEqual([...medium.track_bytes[track].slice(slot*stride,(slot+1)*stride)],f.sector_62encode(source,track,slot));
});

test('DSK rejects malformed or incomplete fields and cancels on a drive switch',()=>{
  const {board}=createMachine();
  const f=board.floppy525;
  const blank=new Uint8Array(size);
  f.load_disk(0,'test.dsk',blank);
  f.load_disk(1,'other.dsk',blank);
  f.setWriteProtected(0,false);f.setWriteProtected(1,false);
  const complete=writeField(f,349);
  begin(board);transmit(board,complete.slice(0,291));board.memory.read(0xc0ee);
  begin(board);const bad=complete.slice();bad[14]=0;transmit(board,bad);board.memory.read(0xc0ee);
  begin(board,track,3);transmit(board,complete);board.memory.read(0xc0ee);
  begin(board);transmit(board,complete.slice(0,10));board.memory.read(0xc0eb);
  transmit(board,complete.slice(10));board.memory.read(0xc0ee);
  assert.deepEqual(f.exportDisk(0),blank);assert.deepEqual(f.exportDisk(1),blank);
  assert.equal(f._disks[0].medium.dirty,false);
});

test('WOZ and NIB do not advertise a writable disk',()=>{
  const {board}=createMachine(); const f=board.floppy525;
  const woz=decodeMedia('disk.woz',fixture(2,[0xd5,0xaa,0x96]));
  f.load_image(0,woz.name,woz.data,woz);
  f.load_image(1,'disk.nib',new Uint8Array(35*6656),{format:'nib'});
  for(let d=0;d<2;d++) {
    assert.equal(f.canWrite(d),false);
    assert.equal(f.setWriteProtected(d,false),false);
    assert.equal(f.exportDisk(d),null);
    assert.equal(f._disks[d].write_protect,true);
  }
});
