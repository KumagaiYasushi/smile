import PDFDocument from 'pdfkit';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {EXPORT_COLUMNS} from '../types/participant-export.ts';
import type {ExportColumn} from '../types/participant-export.ts';
let font:Buffer|undefined;
export function renderParticipantListPdf(input:{event_name:string;columns:ExportColumn[];rows:string[][];caption:string;created_at:string}):Promise<Buffer>{
  font??=readFileSync(join(process.cwd(),'assets/fonts/NotoSansJP-Regular.ttf'));
  return new Promise((resolve,reject)=>{
    const doc=new PDFDocument({size:'A4',layout:'landscape',margin:28,info:{Title:'参加者名簿',Author:'歯周基本治療研究会'}}),chunks:Buffer[]=[];doc.on('data',chunk=>chunks.push(Buffer.from(chunk)));doc.on('end',()=>resolve(Buffer.concat(chunks)));doc.on('error',reject);
    try{
      doc.registerFont('Japanese',font!);doc.font('Japanese');
      const left=28,width=doc.page.width-56,weights:Record<ExportColumn,number>={name:22,name_kana:20,role:10,reception:14,payment:12,attendance:10,email:26,phone:17,amount_due:14,paid_amount:14,difference:18,receipt_number:17};
      const sum=input.columns.reduce((n,c)=>n+weights[c],0),widths=[28,...input.columns.map(c=>(width-28)*weights[c]/sum)],labels=['No.',...input.columns.map(c=>EXPORT_COLUMNS[c])];let y=28,page=0;
      const footer=()=>{doc.fontSize(8).fillColor('#42566b').text(`参加者 ${input.rows.length}名 ／ ${page}ページ`,left,doc.page.height-42,{width,align:'right',lineBreak:false});};
      function header(){page++;doc.fontSize(15).fillColor('#142f45').text('参加者名簿',left,28,{width});doc.fontSize(10).text(input.event_name.replace(/[\r\n]/g,' ').slice(0,200),left,51,{width});doc.fontSize(8).text(`${new Date(input.created_at).toLocaleString('ja-JP',{timeZone:'Asia/Tokyo',hour12:false})}（日本時間）／ ${input.rows.length}名`,left,doc.y+5,{width});doc.text(input.caption,left,doc.y+3,{width});y=doc.y+8;
        doc.fontSize(8);const height=Math.max(...labels.map((v,i)=>doc.heightOfString(v,{width:widths[i]-8})))+12;doc.rect(left,y,width,height).fill('#eaf3f8');let x=left;labels.forEach((text,i)=>{doc.fillColor('#173e56').text(text,x+4,y+5,{width:widths[i]-8,height:height-8});x+=widths[i];});y+=height;
      }
      header();input.rows.forEach((cells,index)=>{const values=[String(index+1),...cells];doc.fontSize(8);const height=Math.max(18,...values.map((v,i)=>doc.heightOfString(v,{width:widths[i]-8})))+10;
        if(y+height>doc.page.height-58){footer();doc.addPage();header();}
        if(index%2===1)doc.rect(left,y,width,height).fill('#f6f9fc');let x=left;
        values.forEach((text,i)=>{doc.fillColor('#203549').text(text,x+4,y+5,{width:widths[i]-8,height:height-8});x+=widths[i];});doc.moveTo(left,y+height).lineTo(left+width,y+height).strokeColor('#d5e1e9').stroke();y+=height;
      });footer();doc.end();
    }catch(e){doc.destroy();reject(e);}
  });
}
