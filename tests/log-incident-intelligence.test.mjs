import test from 'node:test';
import assert from 'node:assert/strict';
import { rankIssues, issueClass } from '../src/shared/logIncidentIntelligence.js';

const group=(id,message,level='E',count=1,fields={})=>({id,count,representative:{message,level,id,...fields}});

test('severity is based on actual crash signals, not the number of red rows',()=>{
 const repeated=group(1,'operation failed','E',1700,{pid:1});
 const fatal=group(2,'FATAL EXCEPTION: main','E',1,{pkg:'com.app'});
 const hang=group(3,'ANR in com.app','E',2,{pkg:'com.app'});
 const rule={...group(4,'custom finding','I'),severity:'warning'};
 const all=[repeated,fatal,hang,rule];
 const ranked=rankIssues(all);
 assert.deepEqual(ranked.rows.map(r=>r.group.id),[3,2,4,1]);
 assert.deepEqual(ranked.counts,{critical:2,warning:1,hint:1});
 assert.equal(ranked.affected,2);
 assert.equal(ranked.rows[0].category,'anr');
 assert.equal(ranked.rows[1].category,'java');
 assert.equal(ranked.rows[3].severity,'hint');
 assert.deepEqual(all.map(x=>x.id),[1,2,3,4]);
 assert.equal(rankIssues(all,'hint').rows.length,1);
});

test('patterns preserve timeout clues and reject common diagnostic counters',()=>{
 assert.equal(issueClass(group(1,'outOfMemoryError: failed to allocate')).severity,'critical');
 assert.equal(issueClass(group(2,'FATAL signal 11 in tid 176')).category,'native');
 assert.equal(issueClass(group(3,'no crash, ANR count 0')).severity,'hint');
 assert.equal(issueClass(group(4,'Input dispatching timed out')).severity,'warning');
 assert.equal(issueClass(group(5,'Watchdog: *** WATCHDOG KILLING SYSTEM PROCESS')).severity,'critical');
 assert.equal(issueClass(group(6,'Binder transaction timeout')).category,'ipc');
});
