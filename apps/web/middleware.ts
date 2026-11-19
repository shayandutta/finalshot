import { NextResponse, type NextRequest } from "next/server";

/**
 * Server-side guard for every /admin page (SPEC_ADDENDUM_2 §3.1): the session
 * cookie is checked against the API before the page renders. The UI never
 * decides on its own. (Cookies are per host, so the API's cookie reaches us too.)
 */
export const config = { matcher: ["/admin/:path*"] };

export async function middleware(req: NextRequest) {
  const { pathname } = req.nextUrl;
  if (pathname === "/admin/login") return NextResponse.next();
  const login = new URL("/admin/login", req.url);
  const cookie = req.cookies.get("fl_admin");
  if (!cookie) return NextResponse.redirect(login);

  const res = await fetch(`${process.env.NEXT_PUBLIC_API_URL}/admin/auth/me`, { headers: { cookie: `fl_admin=${cookie.value}` }, cache: "no-store" }).catch(() => null);
  if (!res || !res.ok) return NextResponse.redirect(login);
  const me = (await res.json()) as { mustChangePassword: boolean };
  if (me.mustChangePassword && pathname !== "/admin/password") return NextResponse.redirect(new URL("/admin/password", req.url));
  return NextResponse.next();
}
