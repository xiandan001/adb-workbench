'use strict';
// Only the host's analysis recipes can include Perfetto modules. Renderer SQL
// runs as a bounded subquery. Never enable SQL file access or extensions.
const allowed=new Set(('abs avg cast char coalesce count date datetime dense_rank first_value glob group_concat hex ifnull iif instr '+
  'julianday lag last_value lead length like lower ltrim max min nullif rank replace round row_number rtrim '+
  'strftime substr substring sum time total trim typeof unicode unixepoch upper trace_start trace_end '+
  'in as over filter from select join on and or where not exists distinct by having when then else').split(' '));
function checkSql(input){
  if(typeof input!=='string'||input.length>12000)throw Error('invalid');
  const sql=input.trim().replace(/;$/,'').trim();
  const tokens=sql.replace(/'(?:[^']|'')*'/g,"''").toLowerCase();
  if(!/^(select|with)\s/.test(tokens)||/;|--|\/\*|["\x60\[\]$:@?\0]|\b(insert|delete|attach|detach|pragma|vacuum|create|update|replace\s+into|drop|load_extension|reindex|recursive|include|export|begin|commit|end\s+transaction)\b/.test(tokens))throw Error('invalid');
  for(const match of tokens.matchAll(/([a-z_][a-z_0-9]*)\s*\(/g)){
    if(!allowed.has(match[1]))throw Error('invalid');
  }
  return 'SELECT * FROM ('+sql+') LIMIT 1001';
}
module.exports={checkSql};
