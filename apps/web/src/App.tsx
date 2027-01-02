import { useState } from 'react';
import { LivePage } from './components/LivePage.tsx';
import { SessionProvider, useSession, type Link } from './lib/session.tsx';
import { MEDICAL_DISCLAIMER, cny } from './lib/text.ts';
import { PlannerPage } from './planner/PlannerPage.tsx';

type Page = 'live' | 'plan';

const LINK_TEXT: Record<Link, string> = { connecting: '连接网关中', online: '网关在线', offline: '离线 · 本机演示' };

function Shell({ page, setPage }: { page: Page; setPage: (page: Page) => void }) {
  const session = useSession();
  return (
    <div className="app">
      <header className="bar">
        <div className="brand">
          <img src="/icon.svg" alt="" width={28} height={28} />
          安巢<small>Hearth</small>
        </div>
        <span className="where">
          {session.scene ? `${session.scene.name}${session.plan ? ` · ${session.plan.placements.length} 台设备 · ${cny(session.plan.totalCostCny)}` : ' · 规划中'}` : '本地优先的家庭健康与安防'}
        </span>
        <nav>
          <button className={`tab ${page === 'live' ? 'on' : ''}`} onClick={() => setPage('live')}>
            实时
          </button>
          <button className={`tab ${page === 'plan' ? 'on' : ''}`} onClick={() => setPage('plan')}>
            规划
          </button>
        </nav>
        <span className={`badge line-${session.link}`}>
          <i className="dot" />
          {LINK_TEXT[session.link]}
        </span>
      </header>
      <main className="page">{page === 'live' ? <LivePage /> : <PlannerPage onRun={() => setPage('live')} />}</main>
      <footer className="disclaimer" role="note">
        {MEDICAL_DISCLAIMER}
      </footer>
    </div>
  );
}

export default function App() {
  const [page, setPage] = useState<Page>('live');
  return (
    <SessionProvider>
      <Shell page={page} setPage={setPage} />
    </SessionProvider>
  );
}
