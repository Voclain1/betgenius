import Link from "next/link";
import { prisma } from "@/lib/prisma";
import { isAdmin } from "@/lib/access";
import { getViewerEntitlement } from "@/lib/viewerEntitlement";
import { audiencesForTier, bookingCategoryLabel, parseBookingLegs, type BookingCategory } from "@/lib/bookingCodes";
import { BookingCodes } from "@/components/BookingCodes";
/** Per-category strip only (Voclain 29 Dec): Banker locked logged-out, VIP only VIP audience. */
export async function BookingCodesStrip({category}:{category:BookingCategory}) {
 const viewer=await getViewerEntitlement();
 if(category==="BANKER" && !viewer.userId && !isAdmin(viewer.role)) return <section className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-xl bg-[#06351b] px-3 py-2 text-sm text-white"><strong>★ Banker booking codes</strong><span className="text-white/80">Sign up free to unlock today's Banker codes.</span><Link className="inline-block rounded-md bg-[#00c853] px-2.5 py-1 text-xs font-bold text-black" href="/register?callbackUrl=/predictions/banker">Sign up free</Link></section>;
 const audiences = category==="VIP" ? ["VIP"] : category==="PREMIUM" ? ["PREMIUM"] : audiencesForTier(viewer.status==="ACTIVE"?viewer.tier:null,isAdmin(viewer.role));
 // Paid categories still require entitlement unless admin
 if((category==="VIP"||category==="PREMIUM") && !isAdmin(viewer.role) && !(viewer.status==="ACTIVE" && (viewer.tier===category || viewer.tier==="PREMIUM"))) return null;
 const codes=await prisma.bookingCode.findMany({where:{active:true,category,expiresAt:{gt:new Date()},audience:{in:audiences as any}},orderBy:{bookmaker:"asc"},select:{id:true,bookmaker:true,code:true,label:true,audience:true,totalOdds:true,legsJson:true,bookedAt:true}}).catch(()=>[]);
 if(!codes.length)return null;
 return <BookingCodes codes={codes.map(c=>({...c,legs:parseBookingLegs(c.legsJson),bookedAt:c.bookedAt?.toISOString()??null,label:bookingCategoryLabel(category)}))}/>;
}
