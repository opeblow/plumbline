import nodemailer from 'nodemailer';

const required=['SMTP_HOST','SMTP_USER','SMTP_PASSWORD','SMTP_FROM'];
export function emailIsConfigured(){return required.every(name=>Boolean(process.env[name]));}
export async function sendMagicLink(email,token){
  if(!emailIsConfigured())throw new Error('Email sign-in is not configured. Set SMTP_HOST, SMTP_USER, SMTP_PASSWORD, SMTP_FROM, and APP_ORIGIN.');
  const secure=process.env.SMTP_SECURE==='true',port=Number(process.env.SMTP_PORT||(secure?465:587));
  const transport=nodemailer.createTransport({host:process.env.SMTP_HOST,port,secure,auth:{user:process.env.SMTP_USER,pass:process.env.SMTP_PASSWORD},connectionTimeout:10000,greetingTimeout:10000,socketTimeout:15000});
  const origin=(process.env.APP_ORIGIN||'http://localhost:5173').replace(/\/$/,'');
  const link=`${origin}/api/auth/verify?token=${encodeURIComponent(token)}`;
  await transport.sendMail({from:process.env.SMTP_FROM,to:email,subject:'Your Plumbline sign-in link',text:`Sign in to Plumbline using this one-time link. It expires in 15 minutes.\n\n${link}\n\nIf you did not request this email, you can ignore it.`,html:`<p>Use this one-time link to sign in to Plumbline. It expires in 15 minutes.</p><p><a href="${link}">Sign in to Plumbline</a></p><p>If you did not request this email, you can ignore it.</p>`});
}
