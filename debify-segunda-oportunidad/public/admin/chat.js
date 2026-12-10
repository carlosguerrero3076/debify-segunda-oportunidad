(() => {
  'use strict';
  const el=id=>document.getElementById('chat-'+id);
  const node=(tag,text,cls)=>{const n=document.createElement(tag);if(text!=null)n.textContent=text;if(cls)n.className=cls;return n;};
  const key=r=>r?`${r.tipo}/${r.id}`:'';
  const fecha=new Intl.DateTimeFormat('es-ES',{dateStyle:'medium',timeStyle:'short'});
  let api=null, epoch=0, selection=0, timer=null, room=null, team=null, messages=[], hasOlder=false, upTo=0, loading=false, sending=false, intent=null;
  const status=t=>{el('status').textContent=t || '';};
  const request=(path,opt)=>api('/chat'+path,opt);
  const json=(method,data)=>({method,body:JSON.stringify(data)});
  function close(){++epoch;clearInterval(timer);timer=null;api=null;room=null;team=null;messages=[];upTo=0;loading=false;sending=false;intent=null;el('send').disabled=false;el('list').replaceChildren();el('rail').replaceChildren();el('text').value='';el('conversation').classList.remove('chat-mobile-open');el('compose').classList.add('hidden');el('manage').classList.add('hidden');el('room').textContent='Elige una conversación';el('description').textContent='';status('');if(document.querySelector('#modal [data-chat-members]')) cerrarModal();}
  function conversations(){return [...team.canales.map(c=>({...c,tipo:'canales'})),...team.directos.map(c=>({...c,tipo:'directos'}))];}
  function sidebar(){
    const rail=el('rail');const active=document.activeElement?.dataset.chatKey;rail.replaceChildren();
    const rs=conversations();
    for(const [title,tipo] of [['Canales','canales'],['Mensajes directos','directos']]){
      rail.append(node('h3',title));
      const rows=rs.filter(r=>r.tipo===tipo);
      if(!rows.length)rail.append(node('p','Sin compañeros activos.','chat-placeholder'));
      for(const r of rows){const b=node('button',null,'chat-link');b.type='button';b.dataset.chatKey=key(r);if(key(room)===key(r))b.setAttribute('aria-current','true');b.append(node('span',(tipo==='canales'?'# ':'')+r.nombre));if(r.sinLeer)b.append(node('span',r.sinLeer>99?'99+':String(r.sinLeer),'chat-count'));b.addEventListener('click',()=>choose(r,true));rail.append(b);if(active===key(r))b.focus({preventScroll:true});}
    }
  }
  function render(scroll){
    const box=el('scroll'),list=el('list');const top=box.scrollTop, prev=box.scrollHeight;
    el('older').classList.toggle('hidden',!hasOlder);
    list.replaceChildren();
    if(!messages.length)list.append(node('p','Todavía no hay mensajes.','chat-empty'));
    for(const m of messages){const article=node('article',null,'chat-message');if(m.autor===team.yo)article.classList.add('chat-mine');const h=node('header');h.append(node('strong',m.autor===team.yo?'Tú':m.nombre));const time=node('time',fecha.format(new Date(m.fecha)));time.dateTime=m.fecha;h.append(time);article.append(h,node('p',m.texto));list.append(article);}
    if(scroll==='bottom')box.scrollTop=box.scrollHeight;
    else if(scroll==='keep')box.scrollTop=top+box.scrollHeight-prev;
  }
  async function index(){const run=epoch;const data=await request('');if(run!==epoch||!api)return;team=data;el('manage').classList.toggle('hidden',!data.gestiona);if(room&&!conversations().some(r=>key(r)===key(room))){choose(null,false);status('Ya no tienes acceso a esa conversación.');}sidebar();}
  async function read(mode='latest'){
    if(!api||!room||loading)return;
    const run=epoch, picked=selection, selected=key(room);loading=true;
    const same=()=>run===epoch&&picked===selection&&selected===key(room)&&!!api;
    try{
      const q=mode==='older'&&messages.length?'?antes='+messages[0].id:mode==='refresh'&&upTo?'?despues='+upTo:'';
      const data=await request(`/${selected}/mensajes${q}`);if(!same())return;
      if(mode==='older'){messages=[...data.mensajes,...messages];hasOlder=data.mas;render('keep');}
      else if(q){if(data.mensajes.length){const box=el('scroll'),bottom=box.scrollHeight-box.clientHeight-box.scrollTop<90;messages=[...messages,...data.mensajes];render(bottom?'bottom':null);}}
      else {messages=data.mensajes;hasOlder=data.mas;render('bottom');}
      if(mode!=='older'&&messages.length){const last=messages.at(-1).id;if(last>upTo&&document.visibilityState==='visible'&&el('conversation').getClientRects().length){await request(`/${selected}/lectura`,json('PUT',{id:last}));if(!same())return;upTo=last;const r=(room.tipo==='canales'?team.canales:team.directos).find(x=>x.id===room.id);if(r)r.sinLeer=0;sidebar();}}
    } catch(e){if(same()){status(e.message);try{await index();}catch{}}}
    finally{if(same())loading=false;}
  }
  function choose(r,mobile){
    if(key(room)===key(r)&&r){if(mobile){el('conversation').classList.add('chat-mobile-open');read('refresh');if(matchMedia('(max-width: 640px)').matches)el('back').focus({preventScroll:true});}return;}
    ++selection;room=r;messages=[];upTo=0;hasOlder=false;loading=false;intent=null;sending=false;el('send').disabled=false;el('text').value='';status('');el('list').replaceChildren();el('older').classList.add('hidden');
    el('room').textContent=r?(r.tipo==='canales'?'# ':'')+r.nombre:'Elige una conversación';el('description').textContent=r?.descripcion||(r?'Mensaje privado entre dos empleados.':'');el('compose').classList.toggle('hidden',!r);el('conversation').classList.toggle('chat-mobile-open',!!r&&mobile);if(team)sidebar();if(r)read();if(r&&mobile&&matchMedia('(max-width: 640px)').matches)el('back').focus({preventScroll:true});
  }
  async function refresh(){if(!api || document.visibilityState==='hidden')return;try{await index();await read('refresh');}catch(e){if(api)status(e.message);}}
  async function open(send){close();api=send;status('Cargando conversaciones…');const run=epoch;try{await index();if(run!==epoch||!team)return;status('');choose(conversations()[0],false);timer=setInterval(refresh,20000);}catch(e){if(run===epoch)status(e.message);}}
  el('back').addEventListener('click',()=>{el('conversation').classList.remove('chat-mobile-open');el('rail').querySelector('[aria-current]')?.focus();});
  el('refresh').addEventListener('click',refresh);
  el('older').addEventListener('click',()=>read('older'));
  el('compose').addEventListener('submit',async ev=>{
    ev.preventDefault();if(!api||!room||sending)return;
    const text=el('text'),texto=text.value.trim();if(!texto)return;
    const run=epoch,picked=selection,k=key(room),same=()=>run===epoch&&picked===selection&&k===key(room)&&!!api;
    if(!intent||intent.texto!==texto)intent={texto,clave:crypto.randomUUID()};
    sending=true;el('send').disabled=true;status('');
    try{await request(`/${k}/mensajes`,json('POST',intent));if(!same())return;if(text.value.trim()===texto)text.value='';intent=null;status('Mensaje enviado.');await read('refresh');}
    catch(e){if(same())status(e.message);}
    finally{if(same()){sending=false;el('send').disabled=false;text.focus();}}
  });
  el('manage').addEventListener('click',async()=>{
    const run=epoch;if(!api)return;
    try{
      const data=await request('/miembros');if(run!==epoch||!api)return;
      const shell=node('section',null,'chat-members');shell.dataset.chatMembers='1';shell.append(node('h2','Miembros de los canales'),node('p','General es para todo el equipo. Los demás canales solo se muestran a sus miembros. Las nuevas altas ven los mensajes publicados desde su incorporación.'));
      const channel=node('select');channel.setAttribute('aria-label','Canal');for(const c of data.canales){const o=node('option',c.nombre);o.value=c.id;channel.append(o);}
      const members=node('div',null,'chat-members-list'), feedback=node('p');feedback.setAttribute('role','status');
      const roles={admin:'Administración',abogados:'Abogados',documental:'Documental',ventas:'Ventas'};
      function populate(){members.replaceChildren();const c=data.canales.find(x=>x.id===channel.value);for(const person of data.personas){const label=node('label'),toggle=node('input');toggle.type='checkbox';toggle.checked=c.miembros.includes(person.id);label.append(toggle,node('span',`${person.nombre} · ${roles[person.rol] || person.rol}`));members.append(label);toggle.addEventListener('change',async()=>{const add=toggle.checked;toggle.disabled=true;feedback.textContent='Guardando…';try{await request(`/miembros/${c.id}/${person.id}`,{method:add?'PUT':'DELETE'});c.miembros=add?[...c.miembros,person.id]:c.miembros.filter(id=>id!==person.id);feedback.textContent=add?'Miembro añadido.':'Miembro retirado.';await index();}catch(e){toggle.checked=!add;feedback.textContent=e.message;}finally{toggle.disabled=false;}});}}
      channel.addEventListener('change',populate);const done=node('button','Cerrar','btn-secondary');done.type='button';done.addEventListener('click',()=>{cerrarModal();el('manage').focus();});shell.append(channel,members,feedback,done);abrirModal('');document.getElementById('modal').append(shell);populate();channel.focus();
    }catch(e){if(run===epoch)status(e.message);}
  });
  window.debifyChat={abrir:open,cerrar:close};
})();
