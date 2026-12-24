import type {NextRequest} from 'next/server';
import {retiredTaskRoute} from '@/lib/retired-task-route';
export async function GET(request:NextRequest){return retiredTaskRoute(request);}
export async function PUT(request:NextRequest){return retiredTaskRoute(request);}
