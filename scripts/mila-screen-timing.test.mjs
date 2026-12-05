
import test from 'node:test';
import assert from 'node:assert/strict';
import { clampMilaScreenSeconds, milaInitiativeMs, milaScreenDue } from './mila-modes.mjs';
test('uses the saved interval and safely clamps missing or corrupted settings',()=>{
 assert.equal(clampMilaScreenSeconds(null),30);
 assert.equal(clampMilaScreenSeconds('bad'),30);
 assert.equal(clampMilaScreenSeconds(0),30);
 assert.equal(clampMilaScreenSeconds("65"),65);
 assert.equal(clampMilaScreenSeconds(999),300);
 assert.equal(clampMilaScreenSeconds(33),35);
});
test('screen cadence is independent of chat and quieter modes remain quieter',()=>{
 assert.equal(milaInitiativeMs('active','game',90),90000);
 assert.equal(milaInitiativeMs('chat-game','game',90),90000);
 assert.equal(milaInitiativeMs('quiet','game',90),180000);
 assert.equal(milaInitiativeMs('quiet','game',300),300000);
 assert.equal(milaInitiativeMs('active','chat',300),20000);
 assert.equal(milaInitiativeMs('quiet','chat',30),60000);
});
test('the countdown resumes from the latest attempt or emitted comment',()=>{
 assert.equal(milaScreenDue('active',30,119999,90000,0),false);
 assert.equal(milaScreenDue('active',30,120000,90000,0),true);
 assert.equal(milaScreenDue('active',30,125000,90000,97000),false);
 assert.equal(milaScreenDue('active',30,127000,90000,97000),true);
 assert.equal(milaScreenDue('active',300,389999,90000,0),false);
 assert.equal(milaScreenDue('active',300,390000,90000,0),true);
});
