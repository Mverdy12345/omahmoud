import { Header } from "@/components/Header";
import { RenderPanel } from "@/components/RenderPanel";
import { ServerConnection } from "@/components/ServerConnection";

/**
 * لوحة التحكم الرئيسية — واجهة عربية RTL.
 * هيدر بحالة /api/health + بطاقتان: خط إنتاج الشورتس، ربط السيرفر.
 */
export default function HomePage() {
  return (
    <div className="min-h-screen flex flex-col bg-background">
      <Header />
      <main className="container mx-auto w-full max-w-7xl px-4 py-6 space-y-6">
        <section className="grid gap-6 lg:grid-cols-2">
          <RenderPanel />
          <ServerConnection />
        </section>
        <footer className="mt-auto pt-4 text-center text-xs text-muted-foreground border-t">
          <p>
            Shorts Pipeline — خادم MCP لخط إنتاج الفيديو · الإصدار 2.0.0
          </p>
        </footer>
      </main>
    </div>
  );
}
