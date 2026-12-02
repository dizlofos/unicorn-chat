'use strict';

window.createUnicornGames=({api,route,identity,act})=>{
 const el=id=>document.getElementById(id);
 const titles={ttt:t('Крестики-нолики'),four:t('Четыре в ряд'),reversi:t('Реверси'),nim:t('Ним'),rps:t('Камень, ножницы, бумага'),guess:t('Угадай число')};
 const shapes={X:'✦',O:'○','.':'·'}, choices=[t('Камень'),t('Бумага'),t('Ножницы')];
 const hidden=new Set();
 let game=null;
 function button(label,command,disabled=false){
  const node=document.createElement('button');node.type='button';node.textContent=label;node.disabled=disabled;node.onclick=command;
  return node;
 }
 function request(action,fields={}){
  const target=identity().peer;
  act(async()=>{
   const result=await api(route('game',target),{action,...fields});
   if(identity().peer!==target)return;
   if(action==='start')hidden.delete(result.game.id);
   render(result.game);
  });
 }
 function render(value){
  game=value;
  const panel=el('game'), board=el('board');
  panel.hidden=!game||hidden.has(game.id)||game.result==='!';
  if(panel.hidden)return;
  const {account,label}=identity();
  const {id,kind,state,result,turn,a}=game;
  const mark=account===a?'X':'O';
  const active=!result&&turn===account;
  let note=result==='='?t('Ничья'):result?result===account?t('Вы победили'):t('Победил ')+label:active?t('Ваш ход'):t('Ход соперника');
  if(kind==='rps'&&!result)note=Object.hasOwn(state.choices,mark)?t('Ждём выбор соперника'):t('Выберите жест');
  el('gameStatus').textContent=titles[kind]+' · '+note;
  el('endGame').hidden=!!result;
  board.replaceChildren();
  board.classList.toggle('inline',!state.board);
  const move=value=>request('move',{id,move:value});
  if(state.board){
   const columns=kind==='four'?7:kind==='reversi'?8:3;
   board.style.setProperty('--columns',columns);
   if(kind==='four'){
    for(let i=0;i<columns;i++)board.append(button(String(i+1),()=>move(i),!active||state.board[i]!=='.'));
   }
   for(const [index,cell] of [...state.board].entries()){
    if(kind==='four'){
     const span=document.createElement('span');span.className='token '+cell.toLowerCase();span.textContent=shapes[cell];board.append(span);
    }else{
     const btn=button(shapes[cell],()=>move(index),!active||cell!=='.'||(kind==='reversi'&&!state.valid.includes(index)));
     btn.setAttribute('aria-label',t('Клетка ')+(index+1));board.append(btn);
    }
   }
  }else if(kind==='nim'){
   state.piles.forEach((amount,pile)=>{
    const row=document.createElement('div');row.textContent=t('Кучка ')+(pile+1)+' · '+amount+' ';
    for(let n=1;n<=amount;n++)row.append(button('−'+n,()=>move(pile*10+n),!active));
    board.append(row);
   });
  }else if(kind==='rps'){
   if(result){
    const summary=document.createElement('span');summary.textContent=t('Ваш выбор: ')+choices[state.choices[mark]]+t(' · соперник: ')+choices[state.choices[mark==='X'?'O':'X']];
    board.append(summary);
   }else choices.forEach((name,index)=>board.append(button(name,()=>move(index),Object.hasOwn(state.choices,mark))));
  }else if(kind==='guess'){
   const note=document.createElement('span');note.textContent=t(state.guesses.at(-1)?.hint)||t('Число от 1 до 30');board.append(note);
   const input=document.createElement('input');input.type='number';input.min=state.low;input.max=state.high;input.placeholder=state.low+'–'+state.high;
   input.setAttribute('aria-label',t('Число'));input.disabled=!active;
   board.append(input,button(t('Проверить'),()=>{if(input.value&&input.reportValidity())move(Number(input.value));},!active));
  }
 }
 el('hideGame').onclick=()=>{if(game)hidden.add(game.id);render(game);};
 el('endGame').onclick=()=>{if(game)request('end',{id:game.id});};
 el('start').onclick=()=>{
  const dialog=el('gameMenu'), list=el('gameChoices');
  list.replaceChildren();
  if(game&&!game.result)list.append(button(t('Вернуться к игре'),()=>{hidden.delete(game.id);dialog.close();render(game);}));
  for(const [kind,title] of Object.entries(titles))
   list.append(button(title,()=>{dialog.close();request('start',{kind});},!!game&&!game.result));
  dialog.showModal();
 };
 el('closeGames').onclick=()=>el('gameMenu').close();
 return {render};
};
