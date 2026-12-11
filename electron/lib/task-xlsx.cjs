'use strict';
// XLSX parts are compressed to private temporary files as rows arrive. Do not
// keep the uncompressed journal or a full workbook in the renderer or in RAM.
const fs = require('node:fs');
const fsp = fs.promises;
const path = require('node:path');
const { createDeflateRaw, crc32 } = require('node:zlib');
const { pipeline } = require('node:stream/promises');
const { once } = require('node:events');
const { randomUUID } = require('node:crypto');
const XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
const NS = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const escape = value => String(value).replace(/[^\t\n\r\u0020-\ud7ff\ue000-\ufffd\u{10000}-\u{10ffff}]/gu,'')
  .replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
function column(n) {
  let name='';
  while (n>0) { n--; name=String.fromCharCode(65+n%26)+name; n=Math.floor(n/26); }
  return name;
}
function cell(value, ref, style) {
  if (value == null || value === '') return '';
  const attrs=' r="'+ref+'" s="'+style+'"';
  if (Number.isFinite(value)) return '<c'+attrs+'><v>'+value+'</v></c>';
  if (String(value).length > 32767) throw Error('XLSX cell too long');
  // No formulas or external relationships, including for device-supplied text.
  const literal = String(value).replace(/_x[0-9a-f]{4}_/gi,m=>'_x005F_'+m.slice(1));
  return '<c'+attrs+' t="inlineStr"><is><t xml:space="preserve">'+escape(literal)+'</t></is></c>';
}
const styles = XML+'<styleSheet xmlns="'+NS+'">'+
  '<fonts count="3"><font><sz val="10"/><name val="Calibri"/></font><font><b/><sz val="10"/><color rgb="FFFFFFFF"/></font><font><b/><sz val="14"/><color rgb="FF115E59"/></font></fonts>'+
  '<fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FF115E59"/><bgColor indexed="64"/></patternFill></fill></fills>'+
  '<borders count="1"><border/></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>'+
  '<cellXfs count="4">'+[0,1,2,3].map(s=>'<xf numFmtId="'+(s===3?10:0)+'" fontId="'+(s===3?0:s)+'" fillId="'+(s===1?2:0)+'" borderId="0" xfId="0" applyAlignment="1" applyNumberFormat="1"><alignment vertical="center" wrapText="1"/></xf>').join('')+
  '</cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>';

function part(dir,name,index) {
  const file=path.join(dir,String(index)), zip=createDeflateRaw({level:3});
  const item={name,file,bytes:0,crc:0};
  const ready=pipeline(zip,fs.createWriteStream(file,{flags:'wx',mode:0o600})).catch(error=>{ item.error=error; });
  let buffer='';
  return Object.assign(item,{
    async append(content,finish=false) {
      buffer+=content;
      if (!finish && buffer.length<65536) return;
      if (item.error) throw item.error;
      const b=Buffer.from(buffer); buffer='';
      item.crc=crc32(b,item.crc); item.bytes+=b.length;
      if (finish) { zip.end(b); await ready; if (item.error) throw item.error; }
      else if (!zip.write(b)) await once(zip,'drain');
    },
    async close(){ zip.destroy(); await ready; }
  });
}

async function assemble(file,parts) {
  const central=[];
  let offset=0;
  async function* blocks() {
    for (const item of parts) {
      const name=Buffer.from(item.name), size=(await fsp.stat(item.file)).size;
      const header=Buffer.alloc(30);
      header.writeUInt32LE(0x04034b50); header.writeUInt16LE(20,4); header.writeUInt16LE(8,8); header.writeUInt16LE(33,12);
      header.writeUInt32LE(item.crc,14); header.writeUInt32LE(size,18); header.writeUInt32LE(item.bytes,22); header.writeUInt16LE(name.length,26);
      const entry=Buffer.alloc(46); entry.writeUInt32LE(0x02014b50); entry.writeUInt16LE(20,4);
      header.copy(entry,6,4); entry.writeUInt32LE(offset,42); central.push(entry,name);
      yield header; yield name; yield* fs.createReadStream(item.file);
      offset+=30+name.length+size;
    }
    const table=Buffer.concat(central), end=Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50); end.writeUInt16LE(parts.length,8); end.writeUInt16LE(parts.length,10);
    end.writeUInt32LE(table.length,12); end.writeUInt32LE(offset,16);
    yield table; yield end;
  }
  await pipeline(blocks(),fs.createWriteStream(file,{flags:'wx',mode:0o600}));
}

async function writeWorkbook(destination,fill) {
  if (!path.isAbsolute(destination) || path.extname(destination).toLowerCase()!=='.xlsx') throw Error('Invalid XLSX path');
  const dir=await fsp.mkdtemp(path.join(path.dirname(destination),'.task-'+randomUUID()+'-'));
  const parts=[], names=[];
  const add = name => { const item=part(dir,name,parts.length); parts.push(item); return item; };
  const sheets=[];
  function sheet(label,columns) {
    let item, count, volume=0;
    const last=column(columns.length);
    const row = (values,styles=[]) => {
      count++;
      return '<row r="'+count+'"'+(count<=2?' ht="24" customHeight="1"':'')+'>'+values.map((v,i)=>cell(v,column(i+1)+count,styles[i]||0)).join('')+'</row>';
    };
    const finish = async () => {
      if (item) await item.append('</sheetData><autoFilter ref="A2:'+last+count+'"/><mergeCells count="1"><mergeCell ref="A1:'+last+'1"/></mergeCells></worksheet>',true);
    };
    async function start() {
      count=0; volume++;
      names.push(label+(volume>1?' '+volume:''));
      item=add('xl/worksheets/sheet'+names.length+'.xml');
      const widths=columns.map(([,width],i)=>'<col min="'+(i+1)+'" max="'+(i+1)+'" width="'+width+'" customWidth="1"/>').join('');
      await item.append(XML+'<worksheet xmlns="'+NS+'"><sheetViews><sheetView workbookViewId="0"><pane ySplit="2" topLeftCell="A3" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><cols>'+widths+'</cols><sheetData>'+
        row([label],[2])+row(columns.map(c=>c[0]),columns.map(()=>1)));
    }
    const ready=start();
    sheets.push(finish);
    return async (values,styles) => {
      await ready;
      if (count===1048576) { await finish(); await start(); }
      await item.append(row(values,styles));
    };
  }
  try {
    const result=await fill(sheet);
    for (const finish of sheets) await finish();
    const map=fn=>names.map((name,i)=>fn(i+1,escape(name))).join('');
    const rels=children=>XML+'<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'+children+'</Relationships>';
    const ref=(id,type,target)=>'<Relationship Id="rId'+id+'" Type="'+REL+'/'+type+'" Target="'+target+'"/>';
    const type=(name,kind)=>'<Override PartName="/xl/'+name+'.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.'+kind+'+xml"/>';
    await add('[Content_Types].xml').append(XML+'<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>'+type('workbook','sheet.main')+type('styles','styles')+map(i=>type('worksheets/sheet'+i,'worksheet'))+'</Types>',true);
    await add('_rels/.rels').append(rels(ref(1,'officeDocument','xl/workbook.xml')),true);
    await add('xl/workbook.xml').append(XML+'<workbook xmlns="'+NS+'" xmlns:r="'+REL+'"><sheets>'+map((i,name)=>'<sheet name="'+name+'" sheetId="'+i+'" r:id="rId'+i+'"/>')+'</sheets></workbook>',true);
    await add('xl/_rels/workbook.xml.rels').append(rels(map(i=>ref(i,'worksheet','worksheets/sheet'+i+'.xml'))+ref(names.length+1,'styles','styles.xml')),true);
    await add('xl/styles.xml').append(styles,true);
    const file=path.join(dir,'report.xlsx');
    await assemble(file,parts);
    await fsp.rename(file,destination);
    return result;
  } finally {
    await Promise.all(parts.map(p=>p.close()));
    await fsp.rm(dir,{recursive:true,force:true});
  }
}
module.exports={writeWorkbook};
