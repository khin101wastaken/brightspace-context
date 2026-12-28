import {createCompanion} from './server.js';
import {cacheDirectory} from './paths.js';
import {createLogger,formatBytes} from './logging.js';
import {COMPANION_VERSION} from './version.js';
import {startBackgroundUpdates} from './background-updates.js';
const log=createLogger({level:process.env.BRIGHTSPACE_LOG_LEVEL || 'info'});
const directory=cacheDirectory();
const port=Number(process.env.BRIGHTSPACE_COMPANION_PORT || 47653);
const tray=process.argv.includes('--tray');
const desktop=process.platform==='darwin';
const managementToken=tray?process.env.BRIGHTSPACE_MANAGEMENT_TOKEN:undefined;
delete process.env.BRIGHTSPACE_MANAGEMENT_TOKEN;
try {
  if(!Number.isInteger(port) || port<0 || port>65535) throw Object.assign(new Error('Invalid companion port.'),{code:'INVALID_PORT'});
  log('app.starting',{pid:process.pid,runtime:process.version,directory});
  const app=await createCompanion({directory,port,log,managementToken,
    analyticsOptions:{onInvitation:tray && managementToken ? ()=>console.log('Show usage invitation') : undefined},
  });
  const stats=await app.cache.stats();log('app.ready',{url:app.url,files:stats.files,bytes:stats.usedBytes});
  // The tray reads these lines through a private child-process pipe.
  // The pairing code is never a field in the diagnostic logger.
  let stopUpdates=()=>{};
  if(tray) {
    console.log(`Browser paired: ${app.browserPaired?'yes':'no'}\nAddress: ${app.url}\nPairing code: ${app.pairingCode}`);
    stopUpdates=startBackgroundUpdates({directory});
  }
  else console.log(`Brightspace Context companion ${COMPANION_VERSION}\nAddress: ${app.url}\nCache: ${directory} (${stats.files} files, ${formatBytes(stats.usedBytes)})\nPairing code: ${app.pairingCode}\nKeep this window open. Pair in the extension's Connect screen.\nLocal demo: ${app.url}/demo/\n${desktop?'Detailed diagnostics: set BRIGHTSPACE_LOG_LEVEL=debug when starting from Terminal.':'Detailed diagnostics: use the Companion (verbose logs) Start menu shortcut.'}`);
  let stopping=false;
  const stop=signal=>{
    if(stopping) return;stopping=true;stopUpdates();log('app.stopping',{signal});
    app.close().then(()=>{log('app.stopped');process.exit(0);},()=>process.exit(1));
  };
  for(const signal of ['SIGINT','SIGTERM']) process.on(signal,()=>stop(signal));
  if(tray) {
    process.stdin.once('end',()=>stop('STDIN_CLOSED'));
    process.stdin.resume();
  }
} catch(error) {
  log('app.start_failed',{code:/^[A-Z][A-Z0-9_]{0,39}$/.test(error.code || '')?error.code:'START_FAILED',directory,port});
  console.error(error.code==='EADDRINUSE'?'Another companion is already using this port. Close it before starting a new copy.':/^(?:VAULT_|KEY_PROTECTION|MIGRATION_CONFLICT)/.test(error.code || '')?`Protected storage could not be unlocked or migrated. Keep the original cache and ${desktop?'Keychain item':'Windows profile and key files'}. Close older app copies and check the reported error code.`:'Check the cache location and configuration, then try again.');
  process.exitCode=1;
}
