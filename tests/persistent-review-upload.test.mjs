import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, writeFileSync, rmSync, symlinkSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';

test('standalone transfer uses verified SSH, literal file paths, bounded encrypted input and matching remote hash before success', () => {
  const directory = mkdtempSync(join(tmpdir(), 'smile-upload-check-'));
  try {
    const archive = join(directory, 'backup " $(touch NEVER).smilebackup');
    writeFileSync(archive, Buffer.concat([Buffer.from('SMILEDBX1'), Buffer.alloc(100, 42)]));
    const ssh = join(directory, 'ssh');
    writeFileSync(ssh, String.raw`#!/usr/bin/env node
      const fs=require('node:fs'),crypto=require('node:crypto');
      if(!process.argv.includes('StrictHostKeyChecking=ask')||!process.argv.includes('-T'))process.exit(10);
      const target=process.argv.at(-1).match(/\/var\/data\/smile-incoming\/initial-[a-f0-9]{16}\.smilebackup/)[0];
      let hash=crypto.createHash('sha256');process.stdin.on('data',b=>hash.update(b));process.stdin.on('end',()=>console.log((process.env.SMILE_TEST_WRONG_HASH?'0'.repeat(64):hash.digest('hex'))+'  '+target));
    `, { mode: 0o700 });
    const run = (file, destination = 'srv-synthetic@ssh.singapore.render.com', extra = {}) => spawnSync(process.execPath, ['scripts/upload-persistent-review.mjs', file, destination], { env: { ...process.env, PATH: directory + ':' + process.env.PATH, ...extra }, encoding: 'utf8', timeout: 10000 });
    const sent = run(archive); assert.equal(sent.status, 0, sent.stderr); assert.ok(sent.stdout.includes('SHA-256の一致'));
    assert.ok(!existsSync(resolve('NEVER')));
    const mismatch = run(archive, undefined, { SMILE_TEST_WRONG_HASH: '1' }); assert.equal(mismatch.status, 1); assert.ok(!mismatch.stdout.includes('一致を確認'));
    assert.equal(run(archive, 'srv@ssh.singapore.render.com;touch NEVER').status, 1);
    const link = join(directory, 'linked.smilebackup'); symlinkSync(archive, link); assert.equal(run(link).status, 1);
    const plain = join(directory, 'seminars.db'); writeFileSync(plain, Buffer.alloc(100)); assert.equal(run(plain).status, 1);
  } finally { rmSync(directory, { recursive: true, force: true }); }
});
