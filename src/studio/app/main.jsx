// 设计工作台入口：把四档状态（路由 / 远端快照 / 本地草稿 / CLI 运行态）与五区外壳接起来。
//
// 分工：
//   - 本文件只做「打开项目、建 store、接 SSE、挂外壳」；
//   - 远端快照由 AppShell 统一拉取（/api/project、/api/designs、/api/design、/api/model、/api/diff）；
//   - 终端写完盘后这里只递增 reloadSignal，是否真的重取由 AppShell 按草稿隔离规则决定；
//   - 具体视口由 views/ViewportHost 按模态组装，外壳与视口互不 import。
import {h, Fragment, render} from 'preact';
import {useState, useEffect, useRef} from 'preact/hooks';
import {createInitialState, createStudioStore} from './core/store.js';
import {connectProjectStream} from './core/stream.js';
import {isDraftDirty} from './core/draft.js';
import {getJson} from './core/transport.js';
import {AppShell} from './shell/AppShell.jsx';
import {ViewportHost} from './views/ViewportHost.jsx';

function initialProject() {
  if (typeof window === 'undefined') return '';
  const injected = window.__STUDIO_PROJECT__;
  if (typeof injected === 'string' && injected.trim()) return injected;
  try {
    const fromQuery = new URLSearchParams(window.location.search).get('project');
    return fromQuery ? fromQuery.trim() : '';
  } catch {
    return '';
  }
}

function freshStore() {
  const hash = typeof window !== 'undefined' ? window.location.hash || '' : '';
  return createStudioStore(createInitialState(hash));
}

function App() {
  const [opened, setOpened] = useState(initialProject);
  const [input, setInput] = useState(initialProject);
  const [error, setError] = useState('');
  const [checking, setChecking] = useState(false);
  const [reloadSignal, setReloadSignal] = useState(0);
  const [store, setStore] = useState(freshStore);
  const previousProject = useRef('');

  // 打开 / 切换项目：先确认 project.json 可读，再换一份干净的 store，避免上一个项目的快照残留。
  async function openProject(rawPath) {
    const value = String(rawPath || '').trim();
    if (!value) {
      setError('请填写项目配置文件路径，例如 my-house/project.json');
      return;
    }
    setChecking(true);
    setError('');
    try {
      const overview = await getJson(`/api/project?path=${encodeURIComponent(value)}`);
      const file = overview?.file || value;
      previousProject.current = opened || file;
      setStore(freshStore());
      setInput(file);
      setOpened(file);
      setReloadSignal(0);
    } catch (e) {
      setError(e?.message || '打不开这个项目');
    } finally {
      setChecking(false);
    }
  }

  // SSE：四类事件分别落到 runtime；store 事件且跟随开启、无脏草稿时通知外壳重取快照。
  useEffect(() => {
    if (!opened) return undefined;
    const disconnect = connectProjectStream(opened, {
      onStatus: (status) => {
        store.dispatch({type: 'runtime/connected', connected: status?.connected === true});
      },
      onHello: (data) => {
        store.dispatch({type: 'runtime/hello', data: data || {}});
      },
      onStore: (event) => {
        store.dispatch({type: 'runtime/storeEvent', event});
        const state = store.getState();
        const saved = state.remote?.design?.version?.payload ?? null;
        const dirty = Boolean(state.draft) && isDraftDirty(state.draft, saved);
        // 有未提交草稿时绝不主动重取：草稿会被 reducer 保住，但界面也不该被推着换稿。
        if (state.runtime?.followCli !== false && !dirty) {
          setReloadSignal(n => n + 1);
        }
      },
      onJob: (frame) => {
        store.dispatch({type: 'runtime/jobFrame', frame: frame || null});
      },
      onLock: (lock) => {
        store.dispatch({type: 'runtime/lockChanged', lock: lock || {locked: false}});
      },
      onError: () => {}
    });
    return () => {
      if (typeof disconnect === 'function') disconnect();
    };
  }, [opened, store]);

  if (!opened) {
    return (
      <div class="app">
        <header>
          <h1>户型设计工作台</h1>
          <input
            type="text"
            value={input}
            placeholder="项目配置文件路径，例如 my-house/project.json"
            onInput={e => setInput(e.currentTarget.value)}
            onKeyDown={e => { if (e.key === 'Enter') openProject(input); }}
          />
          <button class="primary" disabled={checking} onClick={() => openProject(input)}>
            {checking ? '正在打开…' : '打开项目'}
          </button>
          {previousProject.current && (
            <button onClick={() => setOpened(previousProject.current)}>返回工作台</button>
          )}
        </header>
        <main class="work">
          {error && <div class="banner err">{error}</div>}
          <div class="panel">
            <h3>打开一个项目</h3>
            <p class="desc">
              填写 project.json 的路径（相对当前工作目录或绝对路径）。工作台只读写项目内的文件，生成物写入项目 output/。
            </p>
            <p class="meta">
              打开后默认进入最近一稿方案设计；还没有方案的项目会先落在「原始房况」的标注画布。
            </p>
          </div>
        </main>
      </div>
    );
  }

  return (
    <Fragment>
      <AppShell
        projectPath={opened}
        store={store}
        reloadSignal={reloadSignal}
        renderViewport={viewportProps => <ViewportHost {...viewportProps} />}
      />
      <button
        type="button"
        onClick={() => {
          previousProject.current = opened;
          setOpened('');
          setInput(opened);
          setError('');
        }}
        style={{
          position: 'fixed',
          right: '12px',
          bottom: '48px',
          zIndex: 20,
          padding: '4px 10px',
          borderRadius: '999px',
          border: '1px solid #2b3543',
          background: 'rgba(22,27,34,.92)',
          color: '#9aa8b8',
          fontSize: '12px',
          lineHeight: 1.6,
          cursor: 'pointer',
          boxShadow: '0 6px 16px rgba(15,20,28,.18)'
        }}
        title="回到打开项目的引导面板，换一个项目目录"
      >
        ⇄ 打开其他项目
      </button>
      {error && (
        <div
          style={{
            position: 'fixed',
            left: '50%',
            top: '68px',
            transform: 'translateX(-50%)',
            zIndex: 60,
            background: '#fdeae8',
            color: '#a3312a',
            border: '1px solid #f0bdb8',
            borderRadius: '8px',
            padding: '8px 14px',
            fontSize: '13px'
          }}
        >{error}</div>
      )}
    </Fragment>
  );
}

render(<App />, document.getElementById('app'));
