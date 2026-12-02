import {randomInt} from 'node:crypto';

export const games = {
 ttt:'Крестики-нолики', four:'Четыре в ряд', reversi:'Реверси',
 nim:'Ним', rps:'Камень, ножницы, бумага', guess:'Угадай число',
};
const directions=[[-1,-1],[-1,0],[-1,1],[0,-1],[0,1],[1,-1],[1,0],[1,1]];
const opposite=mark=>mark==='X'?'O':'X';
const inside=(row,col,w,h)=>row>=0&&col>=0&&row<h&&col<w;

export function initial(kind){
 switch(kind){
 case 'ttt':return {board:'.'.repeat(9)};
 case 'four':return {board:'.'.repeat(42)};
 case 'reversi':{
  const board=Array(64).fill('.');
  board[27]=board[36]='O';board[28]=board[35]='X';
  return {board:board.join('')};
 }
 case 'nim':return {piles:[3,4,5]};
 case 'rps':return {choices:{}};
 case 'guess':return {secret:randomInt(1,31),guesses:[],low:1,high:30};
 }
}
function line(board,cell,mark,w,h,length){
 const row=Math.floor(cell/w), col=cell%w;
 return [[0,1],[1,0],[1,1],[1,-1]].some(([dr,dc])=>{
  let count=1;
  for(const sign of [-1,1]){
   for(let r=row+dr*sign,c=col+dc*sign;inside(r,c,w,h)&&board[r*w+c]===mark;r+=dr*sign,c+=dc*sign)count++;
  }
  return count>=length;
 });
}
function flips(board,cell,mark){
 if(board[cell]!=='.')return [];
 const row=Math.floor(cell/8), col=cell%8;
 return directions.flatMap(([dr,dc])=>{
  const found=[];let r=row+dr,c=col+dc;
  while(inside(r,c,8,8)&&board[r*8+c]===opposite(mark)){
   found.push(r*8+c);r+=dr;c+=dc;
  }
  return inside(r,c,8,8)&&board[r*8+c]===mark?found:[];
 });
}
export function move(game,state,player,choice){
 const {kind,a,b}=game, other=player===a?b:a;
 const mark=player===a?'X':'O';
 let turn=other,result=null;
 if(!Number.isInteger(choice)||(kind!=='rps'&&game.turn!==player))return null;
 switch(kind){
 case 'ttt':
 case 'four':{
  const width=kind==='ttt'?3:7,height=kind==='ttt'?3:6;
  let cell=choice;
  if(kind==='four'){
   if(choice<0||choice>=width)return null;
   cell=(height-1)*width+choice;
   while(cell>=0&&state.board[cell]!=='.')cell-=width;
  }
  if(state.board[cell]!=='.')return null;
  const board=state.board.slice(0,cell)+mark+state.board.slice(cell+1);
  state.board=board;
  result=line(board,cell,mark,width,height,kind==='ttt'?3:4)?player:board.includes('.')?null:'=';
  break;
 }
 case 'reversi':{
  const taken=flips(state.board,choice,mark);
  if(!taken.length)return null;
  const board=[...state.board];board[choice]=mark;
  for(const cell of taken)board[cell]=mark;
  state.board=board.join('');
  if(!board.some((_,cell)=>flips(board,cell,opposite(mark)).length)){
   if(board.some((_,cell)=>flips(board,cell,mark).length))turn=player;
   else{
    const x=board.filter(value=>value==='X').length,o=board.filter(value=>value==='O').length;
    result=x===o?'=':x>o?a:b;
   }
  }
  break;
 }
 case 'nim':{
  const pile=Math.floor(choice/10), count=choice%10;
  if(count<1||!(state.piles[pile]>=count))return null;
  state.piles[pile]-=count;
  if(state.piles.every(n=>n===0))result=player;
  break;
 }
 case 'rps':{
  if(choice<0||choice>2||Object.hasOwn(state.choices,mark))return null;
  state.choices[mark]=choice;
  const opposing=state.choices[opposite(mark)];
  if(opposing!==undefined)result=opposing===choice?'=':(choice-opposing+3)%3===1?player:other;
  turn='';
  break;
 }
 case 'guess':{
  if(choice<state.low||choice>state.high)return null;
  if(choice===state.secret)result=player;
  else if(choice<state.secret)state.low=choice+1;
  else state.high=choice-1;
  state.guesses.push({mark,value:choice,hint:result?'Верно':choice<state.secret?'Больше':'Меньше'});
  break;
 }
 default:return null;
 }
 return {state,turn,result};
}
export function present(game,viewer){
 if(!game)return null;
 const state=JSON.parse(game.state), mark=viewer===game.a?'X':'O';
 if(game.kind==='guess')delete state.secret;
 if(game.kind==='rps'&&(!game.result||game.result==='!'))state.choices=Object.hasOwn(state.choices,mark)?{[mark]:state.choices[mark]}:{};
 if(game.kind==='reversi')state.valid=game.turn===viewer&&!game.result
  ?[...state.board].flatMap((_,cell)=>flips(state.board,cell,mark).length?[cell]:[]):[];
 return {...game,state};
}
