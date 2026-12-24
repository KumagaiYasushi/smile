// Exercise real hidden-input CLIs through a PTY. Answers travel over stdin, never argv/env.
import { spawnSync } from 'node:child_process';
const driver = String.raw`import os,sys,json,pty,subprocess,select,time
config=json.loads(sys.stdin.read())
master,slave=pty.openpty()
child=subprocess.Popen(config['command'],stdin=slave,stdout=slave,stderr=slave,env=os.environ.copy(),close_fds=True)
os.close(slave)
output=b'';step=0
deadline=time.monotonic()+40
try:
 while time.monotonic()<deadline:
  if select.select([master],[],[],0.1)[0]:
   try: chunk=os.read(master,65536)
   except OSError: break
   if not chunk: break
   output+=chunk
   if len(output)>262144: raise RuntimeError('output too large')
   if step<len(config['prompts']) and config['prompts'][step] in output.decode('utf-8',errors='replace'):
    time.sleep(0.05)
    os.write(master,(config['answers'][step]+chr(10)).encode());step+=1
  if child.poll() is not None: break
 else: raise RuntimeError('terminal timeout')
 code=child.wait(timeout=3)
 sys.stdout.buffer.write(output)
 sys.exit(code if step==len(config['prompts']) else 12)
except Exception:
 child.kill();child.wait();print('terminal fixture failed',file=sys.stderr);sys.exit(13)
finally: os.close(master)
`;
export function privateTerminal(command, prompts, answers, env) {
  return spawnSync('python3', ['-c', driver], { input: JSON.stringify({ command, prompts, answers }), env: { ...process.env, ...env }, encoding: 'utf8', timeout: 45000 });
}
