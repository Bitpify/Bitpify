// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/* Passkeys (WebAuthn) for the admin: add one in Settings → Staff, sign in with one. */
(function(){
  var dec=function(s){s=s.replace(/-/g,'+').replace(/_/g,'/');while(s.length%4)s+='=';var b=atob(s),u=new Uint8Array(b.length);for(var i=0;i<b.length;i++)u[i]=b.charCodeAt(i);return u.buffer};
  var enc=function(buf){var u=new Uint8Array(buf),s='';for(var i=0;i<u.length;i++)s+=String.fromCharCode(u[i]);return btoa(s).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'')};
  var post=function(url,body){return fetch(url,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body||{}),credentials:'same-origin'}).then(function(r){return r.json()})};
  var say=function(el,msg){if(el){el.textContent=msg;el.hidden=!msg}};
  window.hcPasskeyAdd=function(btn){
    var form=btn.form, out=form.querySelector('[data-passkey-msg]'), name=(form.querySelector('[name=name]')||{}).value||'';
    if(!window.PublicKeyCredential){say(out,'This browser has no passkey support.');return}
    btn.disabled=true;say(out,'');
    post('/admin/settings/passkeys/options').then(function(o){
      o.challenge=dec(o.challenge);o.user.id=dec(o.user.id);(o.excludeCredentials||[]).forEach(function(c){c.id=dec(c.id)});
      return navigator.credentials.create({publicKey:o});
    }).then(function(c){
      var r=c.response;
      return post('/admin/settings/passkeys/verify',{name:name,response:{id:c.id,rawId:enc(c.rawId),type:c.type,clientExtensionResults:c.getClientExtensionResults(),authenticatorAttachment:c.authenticatorAttachment||undefined,
        response:{clientDataJSON:enc(r.clientDataJSON),attestationObject:enc(r.attestationObject),transports:r.getTransports?r.getTransports():[]}}});
    }).then(function(j){if(j.ok)location.reload();else{say(out,j.error||'Could not add the passkey.');btn.disabled=false}})
      .catch(function(e){say(out,e&&e.name==='NotAllowedError'?'Cancelled.':'Could not add the passkey: '+(e&&e.message||e));btn.disabled=false});
  };
  window.hcPasskeyLogin=function(btn){
    var out=document.querySelector('[data-passkey-msg]');
    if(!window.PublicKeyCredential){say(out,'This browser has no passkey support.');return}
    btn.disabled=true;say(out,'');
    post('/admin/login/passkey/options').then(function(o){
      if(o.error)throw new Error(o.error);
      o.challenge=dec(o.challenge);(o.allowCredentials||[]).forEach(function(c){c.id=dec(c.id)});
      return navigator.credentials.get({publicKey:o});
    }).then(function(c){
      var r=c.response;
      return post('/admin/login/passkey/verify',{response:{id:c.id,rawId:enc(c.rawId),type:c.type,clientExtensionResults:c.getClientExtensionResults(),authenticatorAttachment:c.authenticatorAttachment||undefined,
        response:{clientDataJSON:enc(r.clientDataJSON),authenticatorData:enc(r.authenticatorData),signature:enc(r.signature),userHandle:r.userHandle?enc(r.userHandle):undefined}}});
    }).then(function(j){if(j.ok)location.assign(j.next||'/admin');else{say(out,j.error||'That passkey was not accepted.');btn.disabled=false}})
      .catch(function(e){say(out,e&&e.name==='NotAllowedError'?'Cancelled. Try again.':'Passkey failed: '+(e&&e.message||e));btn.disabled=false});
  };
  // Buttons: <button data-passkey="add"> inside a form, <button data-passkey="login">.
  document.addEventListener('click', function (e) {
    var b = e.target.closest('[data-passkey]'); if (!b) return;
    e.preventDefault();
    if (b.dataset.passkey === 'add') window.hcPasskeyAdd(b); else window.hcPasskeyLogin(b);
  });
  document.addEventListener('submit', function (e) { if (e.target.matches('[data-passkey-form]')) e.preventDefault(); });
})();
