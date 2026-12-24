// Prepare private delivery files; this does not connect to or mutate the live server.
import { randomBytes } from 'node:crypto';
import { mkdirSync, writeFileSync, readFileSync, realpathSync } from 'node:fs';
import { resolve, dirname, basename, relative, isAbsolute, join, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { hashPassword } from '../lib/auth.ts';

export async function prepareTrialPair(output) {
  const project = realpathSync(resolve(dirname(fileURLToPath(import.meta.url)), '..')), requested = resolve(output), target = join(realpathSync(dirname(requested)), basename(requested));
  const within = relative(project, target);
  if (!(within === '..' || within.startsWith('..' + sep) || isAbsolute(within))) throw new Error('発行情報はソース本体の外へ保存してください。');
  // Never replace a previously issued password or installer.
  mkdirSync(target, { mode: 0o700 });
  const ids = ['trial01@example.invalid', 'trial02@example.invalid'];
  const accounts = [];
  for (const email of ids) {
    const password = randomBytes(24).toString('base64url');
    accounts.push({ email, password, password_hash: await hashPassword(password) });
  }
  const issued = { kind: 'smile-trial-pair-v1', users: accounts.map(({ email, password_hash }) => ({ email, password_hash })) };
  const source = readFileSync(join(project, 'scripts/provision-trial-pair.mjs'), 'utf8').replaceAll("from '../lib/", "from './lib/");
  const invocation = `\ntry { const result=await provisionTrialPair(${JSON.stringify(issued)});\nconsole.log(result.created?'2名の試用アカウントを一般メンバーとして登録しました。':'同じ2名のアカウントは発行済みです。パスワードと権限は変更していません。');\nfor(const email of result.emails)console.log('試用ID：'+email);\nif(result.backup_verified){console.log('登録後のDropbox保存・取得・一時復元照合も完了しました。');console.log('保存名：'+result.backup_file);}\nelse{console.error('2名のアカウント登録は完了しています。登録後のDropbox保存は未確認です。アカウントを作り直さず、node scripts/dropbox-backup.mjs save で再確認してください。');process.exitCode=1;}\n} catch(error) { console.error(error instanceof TrialProvisionError?error.message:'登録を完了できませんでした。既存アカウントやデータを削除せず、状態を確認してください。');process.exitCode=1;}\n`;
  const command = "node --input-type=module <<'SMILE_TRIAL_PAIR_REGISTRATION'\n" + source + invocation + 'SMILE_TRIAL_PAIR_REGISTRATION\n';
  const save = (name, text) => writeFileSync(join(target, name), text, { flag: 'wx', mode: 0o600 });
  save('server-registration.txt', command);
  save('issued-verifiers.json', JSON.stringify(issued));
  for (const [i, account] of accounts.entries()) save(`trial0${i + 1}-login.txt`, `smile 限定試用 ${i + 1}\n\n利用URL：https://smile-persistent-review.onrender.com\nログインID：${account.email}\nパスワード：${account.password}\n\n管理担当者がサーバー登録を完了した後に使用してください。権限は一般メンバーです。現在の架空データで、イベント・参加者・入金・メール下書きなどを自由に操作してください。気づいた点や使いにくい点は、管理担当者へ知らせてください。\n`);
  save('README.md', '# 2名の試用アカウント発行\n\n状態：ログイン情報は準備済み。サーバーへの登録は未実施です。\n\n1. Renderの保存用サービスでShellを開きます。\n2. server-registration.txt の内容をすべてコピーし、黒いShell画面へ貼り付けて実行します。追加のデプロイやMacの起動は不要です。\n3. 「2名の試用アカウントを一般メンバーとして登録しました」と「登録後のDropbox保存・取得・一時復元照合も完了しました」を確認します。\n4. trial01-login.txt とtrial02-login.txtを、それぞれ別のメンバーへ安全な連絡方法で渡してください。登録コマンドや一式全体をメンバーへ渡す必要はありません。\n\n登録前後にDropboxへの保存・取得・照合を行います。登録前の保存に失敗した場合は追加しません。登録後の保存だけが失敗した場合は、登録済みと明示します。同じ発行情報の再実行は既存のパスワードを変更しません。異なる既存アカウントは上書きしません。\n\n発行情報・パスワード・登録コマンドはGitHubやDropboxへ保存しないでください。ログイン情報はパスワード管理アプリ等で保管し、チャットには貼り付けないでください。\n');
  return { output: target, ids, files: ['server-registration.txt', 'trial01-login.txt', 'trial02-login.txt', 'README.md'] };
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    if (process.argv.length !== 3) throw new Error();
    const result = await prepareTrialPair(process.argv[2]);
    console.log('2名分の非公開発行書と登録コマンドを保存しました。サーバーへの登録はまだ行っていません。'); console.log('保存先：' + result.output);
  } catch { console.error('発行書を作成できませんでした。ソース本体の外に、新しい保存先を指定してください。既存の発行情報は上書きしません。'); process.exitCode = 1; }
}
