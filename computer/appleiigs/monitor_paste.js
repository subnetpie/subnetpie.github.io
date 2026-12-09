// Fast input is deliberately separate from typing. Validate the whole
// listing before pausing the machine or touching any guest memory.
const FIRST_RAM = 0x0200, LAST_RAM = 0xbfff;
const hex = n => n.toString(16).toUpperCase().padStart(4, '0');
export const displayHexAddress = n => '$' + hex(n);

export function parseMonitorHex(source) {
  if (source.length > 524288) throw Error('This hex listing is too large.');
  const records = new Map();
  let recordCount = 0, skipped = 0, entry = null;
  for (const [i, raw] of source.split(/\r\n?|\n/).entries()) {
    const line = raw.split(';', 1)[0].trim().replace(/^\*\s*/, '');
    if (!line) continue;
    if (!recordCount && (/^CALL\s*-151$/i.test(line) || /^[a-z][\w -]* v\d+(?:\.\d+)*$/i.test(line))) {
      skipped++; continue;
    }
    const go = /^([a-f0-9]{1,4})\s*G$/i.exec(line);
    if (go && recordCount && entry === null) { entry = parseInt(go[1], 16); skipped++; continue; }
    // Also accept zero-padded addresses from hex dumps, e.g. 00006000:.
    const record = /^(0{0,4}[a-f0-9]{1,4})\s*:\s*([a-f0-9]{2}(?:[ \t]+[a-f0-9]{2})*)$/i.exec(line);
    if (!record || entry !== null) throw Error(`Line ${i+1}: expected a Monitor hex record like 1050: A9 00 60. No bytes loaded.`);
    recordCount++;
    const offset = parseInt(record[1], 16), bytes = record[2].split(/[ \t]+/);
    if (offset < FIRST_RAM || offset + bytes.length - 1 > LAST_RAM)
      throw Error(`Line ${i+1}: fast load is limited to main RAM $0200–$BFFF. No bytes loaded.`);
    for (let j = 0; j < bytes.length; j++) {
      const addr = offset + j, value = parseInt(bytes[j],16);
      if (records.has(addr) && records.get(addr) !== value)
        throw Error(`Line ${i+1}: conflicting bytes at ${displayHexAddress(addr)}. No bytes loaded.`);
      records.set(addr, value);
    }
  }
  if (!records.size) throw Error('Paste a Monitor hex listing first.');
  const ranges = [];
  for (const addr of [...records.keys()].sort((a,b)=>a-b)) {
    const range = ranges.at(-1);
    if (range && range.end + 1 === addr) range.end = addr;
    else ranges.push({start:addr, end:addr});
  }
  return {records, recordCount, skipped, entry, ranges};
}

export function writeMonitorHex(board, plan) {
  for (const [address,byte] of plan.records) {
    if (!Number.isInteger(address) || address<FIRST_RAM || address>LAST_RAM || !Number.isInteger(byte) || byte<0 || byte>255)
      throw Error("Invalid main-RAM write. No bytes loaded.");
  }
  const compat = board.legacyMemory;
  const {aux_write, dms_80store} = compat;
  // Keep the normal RAM/video-shadow write path but explicitly target main
  // RAM, even if the guest had selected auxiliary RAM for ordinary writes.
  try {
    compat.aux_write = false;
    compat.dms_80store = false;
    for (const [address,byte] of plan.records) board.memory.write(address,byte);
  } finally {
    compat.dms_80store = dms_80store;
    compat.aux_write = aux_write;
  }
}
