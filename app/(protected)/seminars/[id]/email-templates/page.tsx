import {redirect} from 'next/navigation';
import {currentUser} from '@/lib/auth-server';
export default async function RetiredTaskPage({params}:{params:Promise<{id:string}>}){if(!await currentUser())redirect('/login');const {id}=await params;redirect(`/seminars/${encodeURIComponent(id)}`);}
