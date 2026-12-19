import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { spawn } from 'node:child_process';

// This file is local runtime data and is excluded from Git and project exports.
export function deepseekCredentialPath(runtimeRoot) {
  return path.join(path.resolve(runtimeRoot), 'deepseek-api-key.dpapi');
}

export async function deepseekCredentialStatus(runtimeRoot) {
  try {
    const info = await stat(deepseekCredentialPath(runtimeRoot));
    return info.isFile() && info.size > 0 ? 'PRESENT_UNVERIFIED' : 'EMPTY';
  } catch (error) {
    if (error.code === 'ENOENT') return 'MISSING';
    return 'UNREADABLE';
  }
}

// Called only by a future explicitly authorized transport; never log the return value.
export async function readDeepseekCredential(runtimeRoot) {
  if (process.platform !== 'win32') throw Object.assign(new Error('Windows DPAPI required'), {code:'CREDENTIAL_PLATFORM_UNSUPPORTED'});
  const encrypted = await readFile(deepseekCredentialPath(runtimeRoot));
  const script = "$ErrorActionPreference='Stop';Add-Type -AssemblyName System.Security;$inputData=[Console]::In.ReadToEnd();$entropy=[Text.Encoding]::UTF8.GetBytes('Creative-Agent-Studio/DeepSeek/v1');$bytes=[Security.Cryptography.ProtectedData]::Unprotect([Convert]::FromBase64String($inputData),$entropy,[Security.Cryptography.DataProtectionScope]::CurrentUser);[Console]::Out.Write([Convert]::ToBase64String($bytes));[Array]::Clear($bytes,0,$bytes.Length)";
  const key = await new Promise((resolve,reject)=>{const child=spawn('powershell.exe',['-NoProfile','-NonInteractive','-Command',script],{stdio:['pipe','pipe','pipe'],windowsHide:true});let output='';child.stdout.setEncoding('utf8');child.stdout.on('data',x=>output+=x);child.on('error',()=>reject(Object.assign(new Error('Credential process unavailable'),{code:'CREDENTIAL_UNAVAILABLE'})));child.on('close',code=>code===0?resolve(Buffer.from(output,'base64').toString('utf8').trim()):reject(Object.assign(new Error('Credential decryption failed'),{code:'CREDENTIAL_UNAVAILABLE'})));child.stdin.end(encrypted.toString('base64'))});
  if (!key || /[\r\n]/.test(key)) throw Object.assign(new Error('DeepSeek credential must be a single nonempty line'), { code: 'CREDENTIAL_INVALID' });
  return key;
}
