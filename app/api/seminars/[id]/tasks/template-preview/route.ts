import type {NextRequest} from 'next/server';
import {retiredTaskRoute} from '@/lib/retired-task-route';
export async function POST(request:NextRequest){return retiredTaskRoute(request);}
