import type {NextRequest} from 'next/server';
import {retiredTaskRoute} from '@/lib/retired-task-route';
export async function GET(request:NextRequest){return retiredTaskRoute(request);}
