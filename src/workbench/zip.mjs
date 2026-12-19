import { deflateRawSync } from 'node:zlib';

const crcTable=(()=>{const t=new Uint32Array(256);for(let n=0;n<256;n++){let c=n;for(let k=0;k<8;k++)c=(c&1)?(0xedb88320^(c>>>1)):(c>>>1);t[n]=c>>>0}return t})();
const crc32=b=>{let c=0xffffffff;for(const x of b)c=crcTable[(c^x)&255]^(c>>>8);return (c^0xffffffff)>>>0};
const u16=(b,o,n)=>b.writeUInt16LE(n,o),u32=(b,o,n)=>b.writeUInt32LE(n>>>0,o);
export function makeZip(entries){
  const locals=[],centrals=[];let offset=0;
  for(const entry of entries){const name=Buffer.from(entry.name.replaceAll('\\','/'),'utf8'),raw=Buffer.from(entry.bytes),compressed=deflateRawSync(raw),crc=crc32(raw),local=Buffer.alloc(30+name.length);
    u32(local,0,0x04034b50);u16(local,4,20);u16(local,6,0x0800);u16(local,8,8);u32(local,14,crc);u32(local,18,compressed.length);u32(local,22,raw.length);u16(local,26,name.length);u16(local,28,0);name.copy(local,30);locals.push(local,compressed);
    const central=Buffer.alloc(46+name.length);u32(central,0,0x02014b50);u16(central,4,0x0314);u16(central,6,20);u16(central,8,0x0800);u16(central,10,8);u32(central,16,crc);u32(central,20,compressed.length);u32(central,24,raw.length);u16(central,28,name.length);u32(central,42,offset);name.copy(central,46);centrals.push(central);offset+=local.length+compressed.length;
  }
  const cd=Buffer.concat(centrals),end=Buffer.alloc(22);u32(end,0,0x06054b50);u16(end,8,entries.length);u16(end,10,entries.length);u32(end,12,cd.length);u32(end,16,offset);
  return Buffer.concat([...locals,cd,end]);
}
