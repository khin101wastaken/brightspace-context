const credentialPattern=/^[a-f0-9]{64}$/;
let showInvitation=location.search==='?usage' && credentialPattern.test(location.hash.slice(1));
const launchToken=location.hash.slice(1);
let token=location.hash ? launchToken : history.state?.managementToken;
if(location.hash) {
  // Keep authorization on this history entry so a reload can reuse it.
  const state=credentialPattern.test(launchToken)?{managementToken:launchToken}:null;
  history.replaceState(state,'',location.pathname);
}
const element=id=>document.getElementById(id);
const controls=element('controls'),notice=element('notice'),library=element('library');
const size=bytes=>bytes>=1024*1024?`${(bytes/1024/1024).toFixed(1)} MB`:`${Math.ceil(bytes/1024)} KB`;
const reporting=element('analytics-enabled');
const updateCheck=element('update-check'),checkUpdateButton=element('check-update'),updateStatus=element('update-status'),updateLinkRow=element('update-link-row'),updateLink=element('update-link');
const setupUrl='https://brightspace-context.khin101.chatgpt.site/setup/';
function clearUpdateState() {
  updateCheck.hidden=true;
  updateStatus.textContent='';
  updateLinkRow.hidden=true;
  checkUpdateButton.disabled=false;
  checkUpdateButton.removeAttribute('aria-busy');
}
let busy=false,displayedLibrary=library.value,reportingAvailable=false;

async function request(endpoint,method='GET',body) {
  const response=await fetch(`api/${endpoint}?library=${library.value}`,{
    method,headers:{Authorization:`Bearer ${token}`,...(body?{'Content-Type':'application/json'}:{})},
    ...(body?{body:JSON.stringify(body)}:{}),cache:'no-store',signal:AbortSignal.timeout(10000),
  });
  if(response.status===401) {
    token=null;
    history.replaceState(null,'');
    controls.hidden=true;
    element('pairing').textContent='';
    element('companion-version').hidden=true;
    clearUpdateState();
  }
  const value=await response.json();
  if(!response.ok) throw new Error(value.error || 'The companion could not complete the request.');
  return value;
}

function renderList(id,items,empty,row) {
  const list=element(id);
  list.replaceChildren(...items.map(row));
  if(!items.length) {
    const li=document.createElement('li');li.className='empty';li.textContent=empty;list.append(li);
  }
}

function row(title,detail,action,label) {
  const item=document.createElement('li'),text=document.createElement('div'),labelText=document.createElement('span'),meta=document.createElement('small');
  text.className='row-copy';
  labelText.className='row-title';
  labelText.textContent=title;
  meta.textContent=detail;
  text.append(labelText,meta);
  item.append(text);
  if(action) {
    const button=document.createElement('button');
    button.textContent=label;
    button.setAttribute('aria-label',`${label} ${title}`);
    button.onclick=action;
    item.append(button);
  }
  return item;
}

function renderConnection(connectionState,connected) {
  const connection=element('connection-status');
  const hint=element('connection-hint');
  const isDemo=library.value==='demo';
  const libraryName=isDemo?'Local demo':'NYU Brightspace';
  const state=connectionState==='unpaired'||connectionState==='disconnected'||connectionState==='connected'?
    connectionState:
    (connected===true?'connected':null);
  const labels={
    unpaired:'Chrome not paired',
    disconnected:isDemo?'Local demo disconnected':'Chrome retrieval disconnected',
    connected:isDemo?'Local demo connected':'Chrome retrieval connected',
  };
  const hints={
    unpaired:'Open the extension and enter the pairing code from Connect, then select Refresh.',
    disconnected:`Browser is paired, but ${libraryName} retrieval is offline. Open Chrome with the extension enabled, then select Refresh.`,
  };
  connection.textContent=state?labels[state]:(isDemo?'Waiting for Local demo retrieval':'Waiting for Chrome retrieval');
  connection.dataset.connected=String(state==='connected');
  if(state) connection.dataset.connectionState=state;
  else delete connection.dataset.connectionState;
  const hintText=state?hints[state]||'':'';
  hint.textContent=hintText;
  hint.hidden=!hintText;
  if(hintText) connection.setAttribute('aria-describedby','connection-hint');
  else connection.removeAttribute('aria-describedby');
}

async function refresh() {
  const {version,pairingCode,connected,connectionState,analytics,stats,pending,documents}=await request('status');
  const versionLabel=element('companion-version');
  versionLabel.textContent=`Version ${version}`;
  versionLabel.hidden=false;
  updateCheck.hidden=false;
  element('pairing').textContent=pairingCode;
  renderConnection(connectionState,connected);
  element('queue-count').textContent=String(pending.length);
  element('usage').textContent=`${stats.files} cached · ${size(stats.usedBytes)} of ${size(stats.budgetBytes)} used`;
  const capacity=element('capacity');
  capacity.max=stats.budgetBytes;
  capacity.value=stats.usedBytes;
  element('clear').disabled=!documents.length;
  reportingAvailable=analytics?.configured===true;
  reporting.checked=analytics?.enabled===true;
  element('analytics-status').textContent=reportingAvailable?
    (reporting.checked?'On. Counts are sent after each UTC day ends.':'Off. No usage reports are collected or sent.'):
    'Reporting is unavailable in this setup. No usage reports are collected or sent.';
  renderList('queue',pending,'No pending file requests.',job=>row(
    job.title,
    {queued:'Queued',needs_login:'Waiting for sign-in',fetching:'Fetching in Chrome'}[job.state],
    job.state==='fetching'?null:()=>perform(async()=>{
      await request(`requests/${job.requestId}/cancel`,'POST');
      return 'Retrieval cancelled.';
    }),
    'Cancel',
  ));
  renderList('files',documents,'No cached files.',file=>row(
    file.title,
    `${file.courseTitle} · ${file.extension?.toUpperCase() || 'File'} · ${size(file.bytes)} · ${new Date(file.fetchedAt).toLocaleDateString()}`,
    ()=>{if(confirm(`Remove “${file.title}” from this cache?`)) void remove(`cache/${file.id}`);},
    'Remove',
  ));
  controls.hidden=false;
  displayedLibrary=library.value;
  if(showInvitation && reportingAvailable && !reporting.checked) {
    element('sample-report').textContent=JSON.stringify({
      schema:1,installationId:'00000000-0000-4000-8000-000000000000',day:'2026-12-01',
      version,platform:'win32',retrievals:5,failures:1,cacheHits:2,syncs:1,visualReads:3,
    },null,2);
    element('invitation').showModal();
  }
  showInvitation=false;
}

async function perform(action,{reload=true}={}) {
  if(busy) return;
  busy=true;
  library.disabled=true;
  reporting.disabled=true;
  try {
    notice.textContent=await action() || '';
    if(reload) await refresh();
  } catch(error) {
    notice.textContent=error.message;
    library.value=displayedLibrary;
    if(reload && token) await refresh().catch(()=>{});
  } finally {
    busy=false;
    library.disabled=false;
    reporting.disabled=!reportingAvailable;
  }
}

const remove=endpoint=>perform(async()=>{
  const {removed}=await request(endpoint,'POST');
  return `Removed ${removed} cached ${removed===1?'file':'files'}.`;
});
element('refresh').onclick=()=>perform(refresh,{reload:false});
library.onchange=()=>perform(refresh,{reload:false});
element('copy-code').onclick=async()=>{
  try {
    await navigator.clipboard.writeText(element('pairing').textContent);
    notice.textContent='Pairing code copied.';
  } catch {
    notice.textContent='Select the pairing code to copy it manually.';
  }
};
element('clear').onclick=()=>{
  if(confirm(`Clear all cached files in ${library.selectedOptions[0].textContent}?`)) void remove('cache');
};
const invitation=element('invitation');
element('decline').onclick=()=>invitation.close();
element('share').onclick=async()=>{
  const share=element('share'),decline=element('decline'),error=element('invite-error');
  share.disabled=decline.disabled=true;
  try {
    await request('analytics','POST',{enabled:true});
    invitation.close();
    await perform(async()=>'Usage reports enabled.');
  } catch {
    error.hidden=false;
    error.textContent='Could not confirm your choice. Try again or check Usage reports.';
  } finally {share.disabled=decline.disabled=false;}
};
invitation.oncancel=event=>{if(element('share').disabled) event.preventDefault();};
reporting.onchange=()=>perform(async()=>{
  const enabled=reporting.checked;
  await request('analytics','POST',{enabled});
  return enabled?'Usage reports enabled.':'Usage reports turned off. Unsent counts and the installation ID were deleted.';
});
element('codex').onclick=()=>perform(async()=>{
  const {state}=await request('codex','POST');
  if(state==='existing') return 'Codex already has a Brightspace entry. Check it in Settings → MCP servers. Use the manual steps below if you need to replace it.';
  return 'Brightspace is registered. Quit and reopen Codex to load the Brightspace connection.';
},{reload:false});
checkUpdateButton.onclick=async()=>{
  if(checkUpdateButton.disabled || !token) return;
  checkUpdateButton.disabled=true;
  checkUpdateButton.setAttribute('aria-busy','true');
  updateLinkRow.hidden=true;
  updateStatus.textContent='Checking for updates…';
  try {
    const result=await request('check-update','POST');
    if(!token) return;
    updateStatus.textContent=typeof result?.message==='string' && result.message?
      result.message:
      'Could not check for updates.';
    const hasUpdate=result?.updateAvailable===true && result?.setupUrl===setupUrl;
    updateLink.href=setupUrl;
    updateLinkRow.hidden=!hasUpdate;
  } catch(error) {
    if(!token) return;
    updateStatus.textContent=error?.message || 'Could not check for updates.';
    updateLinkRow.hidden=true;
  } finally {
    checkUpdateButton.disabled=false;
    checkUpdateButton.removeAttribute('aria-busy');
  }
};

if(credentialPattern.test(token)) void perform(refresh,{reload:false});
else notice.textContent='Open the dashboard from the Brightspace Context menu.';
