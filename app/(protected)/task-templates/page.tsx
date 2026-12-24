import {redirect} from 'next/navigation';
import {currentUser} from '@/lib/auth-server';
export default async function RetiredTaskTemplates(){if(!await currentUser())redirect('/login');redirect('/settings');}
