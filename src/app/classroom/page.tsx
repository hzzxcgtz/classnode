'use client';

import { useRef } from 'react';
import { SvgAvatar } from '@/components/svg-avatar';
import { useRouter } from 'next/navigation';
import type { Socket } from 'socket.io-client';
import { IdentityPicker } from './identity/identity-picker';
import { ClassroomToast } from './layer-overlays';
import { useClassroomSession } from './use-classroom-session';
import { ClassroomShell } from './shell/classroom-shell';

export default function StudentChatPage() {
  return (
    <>
      {/* 这一块只放**全课堂共用**的样式与关键帧。三个 keyframe 各自的消费者：
          · thinkingWave → chat/streaming-indicator.tsx（「正在思考」逐字波浪）
          · notifSlideUp → chat/chat-panel.tsx（教师通知气泡）、chat/message-item.tsx
          · spin         → chat/chat-panel.tsx（发送中菊花）。⚠️ globals.css 里另有一份同名
            的 `spin`，本文件这份是历史冗余（不是死代码，删它要连着确认全局那份仍在）。
          （`blink` / `teacherBubbleIn` 已随 Task 9 删除：全树零引用。） */}
      <style>{`
        :root { --primary: #667eea; --text-secondary: #6b7280; --border: #e5e7eb; --bg: #f3f4f6; --danger: #a85d5d; --primary-light: #eef3f8; }
        @keyframes thinkingWave { 0%,60%,100% { color: #94a3b8 } 30% { color: #818cf8 } }
        @keyframes notifSlideUp { from { opacity:0; transform: translateY(10px); } to { opacity:1; transform: translateY(0); } }
        @keyframes spin { from { transform: rotate(0deg); } to { transform: rotate(360deg); } }
        ::-webkit-scrollbar { width: 4px; }
        ::-webkit-scrollbar-track { background: #f1f5f9; }
        ::-webkit-scrollbar-thumb { background: #cbd5e1; border-radius: 4px; }
        ::-webkit-scrollbar-thumb:hover { background: #94a3b8; }
      `}</style>
      {/* 这里原本套着一层 `<Suspense>`（fallback 是「加载中...」全屏态）。它当年是为
          `useSearchParams` 准备的：静态导出预渲染时，读 search params 的组件必须被
          Suspense 边界包住。现在课堂码直接从 `window.location.search` 解析
          （use-classroom-session.ts / use-student-session.ts），同步渲染、没有可挂起的分支，
          那个 fallback 永远不会出现 —— 摆饰。真要有挂起，`ClassroomOrchestrator` 自己的
          `step === 'loading'` 分支才是那屏「正在连接课堂...」。 */}
      <ClassroomOrchestrator />
    </>
  );
}

/**
 * 编排者：step 状态机 + loading/identity 分支 + 挂载外壳。
 * 这里创建的 ref 同时交给外壳与面板，两侧必须是同一个对象（M0 Ruling 8）。
 */
function ClassroomOrchestrator() {
  const router = useRouter();
  const switchMemberDialog = useRef<HTMLDialogElement>(null);
  const wsRef = useRef<Socket | null>(null);
  const statusSocketRef = useRef<Socket | null>(null);
  const chatConnectionGenerationRef = useRef(0);
  const seenNotifIdsRef = useRef<Set<string>>(new Set());
  // useChatSocket 上移到外壳后，它内部使用的 ref 仍在这里声明：外壳与面板必须拿到
  // 同一个对象，否则停止生成 / 发送闸门 / 卸载清理会静默失效（M0 Ruling 8）。
  const sendingRef = useRef(false);
  const identityConflictTimerRef = useRef<number | null>(null);
  const teacherNotifTimerRef = useRef<number | null>(null);
  const streamingBufferRef = useRef('');
  const streamingRafRef = useRef<number | null>(null);

  const session = useClassroomSession({
    router,
    wsRef,
    statusSocketRef,
    chatConnectionGenerationRef,
    seenNotifIdsRef,
    sendingRef,
    identityConflictTimerRef,
    teacherNotifTimerRef,
    streamingBufferRef,
    streamingRafRef,
  });

  if (session.step === 'loading') {
    return (
      <div style={{ minHeight: '100vh', display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'linear-gradient(135deg, #667eea 0%, #764ba2 100%)', color: 'white' }}>
        <div style={{ textAlign: 'center' }}>
          {/* ★ M6b/4 的学生端那一半（独立审查 2026-09-25 补：原先只做了教师端，本条却挂着 ✅）。
              这一屏是「等服务端往返」的等待态，此前**只有两行字**，看不出是不是卡住了。
              旋转圈用本文件 `:23` 已有的全局 `@keyframes spin`（不是 CSS 模块 ⇒ 名字不做哈希，
              内联引用成立）。颜色走 `currentColor` —— 外层文字是白的，底色是深色渐变。 */}
          <div
            aria-hidden="true"
            style={{
              width: 22, height: 22, margin: '0 auto 14px', borderRadius: '50%',
              border: '2px solid currentColor', borderTopColor: 'transparent',
              opacity: 0.85, animation: 'spin .7s linear infinite',
            }}
          />
          <div style={{ fontSize: "1rem", marginBottom: 8 }}>正在连接课堂...</div>
          <div style={{ fontSize: "0.813rem", opacity: 0.7 }}>互动码: <span>{session.code}</span></div>
        </div>
      </div>
    );
  }

  if (session.step === 'identity') {
    return (
      <>
        <IdentityPicker
          classroom={session.classroom}
          students={session.students}
          selectedStudent={session.selectedStudent}
          identitySearch={session.identitySearch}
          onIdentitySearchChange={session.setIdentitySearch}
          onlineStudentIds={session.onlineStudentIds}
          avatarSvgs={session.avatarSvgs}
          joiningClassroom={session.joiningClassroom}
          loadError={session.loadError}
          onSelectStudent={session.setSelectedStudent}
          onConfirm={session.handleIdentityConfirm}
          onExit={session.handleExit}
        />
        {/* ★ 2026-10-09（审计 §B22）：**这一屏也要有提示的宿主**。
            `handleIdentityConfirm` 失败时（课堂已结束 / 服务端刚重启 / 断网）会设一句
            `error` 提示，而这一支从前只渲染 `<IdentityPicker>` ⇒ 学生点了「进入课堂」
            之后**屏幕上不出现任何文字**（按钮从「进入中」转回原样），他只能靠猜。
            ⚠️ 用共用的 `ClassroomToast`（关闭即清会话级 `toast`、自带的 3 秒计时器都在它里面）。
            ⚠️ 这里**不用** `useOverlayPortal`：那一层是给切换动画里的层准备的（动画的
            `transform` 会把 `position: fixed` 重新锚定到层盒子）。本页是页面级分支、
            没有带动画的祖先 —— 若将来给它套上动画容器，这里要一并改成 portal。 */}
        <ClassroomToast toast={session.toast} setToast={session.setToast} />
      </>
    );
  }

  // `'home'`（首页）与 `'shell'`（模块）是**同一个外壳**的两个相（§4.2），所以这里是
  // 一个 return 而不是两个分支：外壳是单页，两个相之间不发生卸载（§4.11 B3 —— 一旦某个
  // Tab 有自己的路由，页面会重挂、`restoreSessionFromUrl` 重跑、socket 与会话全部重建）。
  // 「现在在哪个相」归外壳（use-module-tabs），它把相位镜像回 `step`（见 onStepChange）。
  //
  // 两个入参对象都是 `Omit` 过的：`active` 归外壳注入（Task 1 的五处门全靠它，漏传没有任何
  // 编译期信号），`onOpenModule` 也一样。Task 4 在这条分支里留过一个「点开模块」的中转函数
  // （把学伴映射成进 shell、把另外两个映射成弹提示），本任务已**整个删除** —— 模块真的能打开
  // 之后，中转必须由外壳的三个入口接管（首页卡片、Tab 栏、以及将来任何入口），否则 `open`
  // 态的学习单会永远弹「这个模块还在准备中」，而 `preview`/`hidden` 都表现正常，症状极难归因。
  // 所以这里不再出现任何模块分派逻辑：`Omit` 让「谁负责打开模块」在类型上只剩外壳一个答案。
  return (
    <>
    <ClassroomShell
      key={session.selectedStudent?.id}
      onStepChange={session.setStep}
      // ★ M5a：课堂级「锁定作答」。会话层是唯一持有者（专门 state + socket 事件），
      // 外壳只把它搬给学习单面板 —— 不从 `session.classroom` 那个 15 秒快照里读。
      answersLocked={session.answersLocked}
      // ★ 2026-09-30：教师「逐题开放」的清单（socket 广播）。与上面那条同一类 ——
      // 会话层是唯一持有者，外壳只把它搬给学习单面板。
      worksheetOpen={session.worksheetOpen}
      onWorksheetOpenSync={session.syncWorksheetOpen}
      chat={{
        code: session.code,
        classroom: session.classroom,
        selectedStudent: session.selectedStudent,
        avatarSvgs: session.avatarSvgs,
        avatarTokenCount: session.avatarTokenCount,
        allStudentAvatars: session.allStudentAvatars,
        teacherMsgs: session.teacherMsgs,
        messages: session.messages,
        loadingMessages: session.loadingMessages,
        waitingAI: session.waitingAI,
        paused: session.paused,
        agentDisabled: session.agentDisabled,
        shieldWarning: session.shieldWarning,
        toast: session.toast,
        loadError: session.loadError,
        connected: session.connected,
        connectionError: session.connectionError,
        streamingContent: session.streamingContent,
        thinkingContent: session.thinkingContent,
        teacherNotifBubble: session.teacherNotifBubble,
        blacklisted: session.blacklisted,
        webappDemand: session.webappDemand,
        setSelectedStudent: session.setSelectedStudent,
        setAvatarSvgs: session.setAvatarSvgs,
        setAllStudentAvatars: session.setAllStudentAvatars,
        setMessages: session.setMessages,
        setWaitingAI: session.setWaitingAI,
        setShieldWarning: session.setShieldWarning,
        setToast: session.setToast,
        setConnectionError: session.setConnectionError,
        setStreamingContent: session.setStreamingContent,
        setThinkingContent: session.setThinkingContent,
        setTeacherNotifBubble: session.setTeacherNotifBubble,
        fetchStudentTokens: session.fetchStudentTokens,
        onSwitchIdentity: () => {
          if (session.selectedStudent?.groupMemberId) switchMemberDialog.current?.showModal();
          else session.handleSwitchIdentity();
        },
        onExit: session.handleExit,
        onRetryRestore: session.handleRetryRestore,
        wsRef,
        chatConnectionGenerationRef,
        sendingRef,
        identityConflictTimerRef,
        teacherNotifTimerRef,
        streamingBufferRef,
        streamingRafRef,
      }}
      home={{
        classroom: session.classroom,
        selectedStudent: session.selectedStudent,
        avatarSvgs: session.avatarSvgs,
        messages: session.messages,
        toast: session.toast,
        setToast: session.setToast,
      }}
    />
    <dialog ref={switchMemberDialog} aria-labelledby="switch-member-title" aria-describedby="switch-member-description"
      className="m-auto w-[min(25rem,90vw)] max-h-[90dvh] overflow-auto rounded-3xl border border-indigo-100 bg-white p-0 text-slate-900 shadow-2xl backdrop:bg-slate-950/45">
      <header className="border-b border-indigo-100 bg-indigo-50 px-5 py-4">
        <div className="flex items-center justify-between gap-3">
          <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
            <h2 id="switch-member-title" className="text-lg font-semibold">切换组员</h2>
            <span className="rounded-full bg-white px-2.5 py-1 text-xs font-medium text-indigo-700">{session.selectedStudent?.groupName}</span>
          </div>
          <button type="button" aria-label="关闭" className="grid size-9 shrink-0 place-items-center rounded-full border border-indigo-100 bg-white text-slate-600 hover:bg-indigo-100"
            onClick={() => switchMemberDialog.current?.close()}>
            <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><path d="m6 6 12 12M18 6 6 18" /></svg>
          </button>
        </div>
        <p id="switch-member-description" className="mt-2 text-sm text-slate-600">选择接下来使用这台设备的同学。</p>
      </header>
      <div className="px-5 py-4">
        {session.toast?.type === 'error' && <p role="alert" className="mb-3 text-sm text-red-700">{session.toast.msg}</p>}
        <div className="grid gap-2">
          {session.selectedStudent?.groupMembers?.map(member => {
            const current = member.id === session.selectedStudent?.groupMemberId;
            const avatar = member.avatarId ? session.avatarSvgs[member.avatarId] : undefined;
            return <button key={member.id} type="button" aria-current={current || undefined}
              className={`flex min-h-12 w-full items-center gap-3 rounded-xl border px-3 py-2 text-left text-sm focus-visible:outline-2 focus-visible:outline-indigo-500 ${current ? 'border-indigo-200 bg-indigo-50 text-indigo-950' : 'border-slate-200 bg-white hover:border-indigo-300 hover:bg-slate-50'}`}
              disabled={current || session.joiningClassroom}
              onClick={async () => { if (await session.switchGroupMember(member)) switchMemberDialog.current?.close(); }}>
              <span aria-hidden="true" className="grid size-9 shrink-0 place-items-center overflow-hidden rounded-full bg-indigo-100 font-semibold text-indigo-800">
                {avatar ? <SvgAvatar svg={avatar} size={36} fallback={member.name[0]} /> : member.name[0]}
              </span>
              <span className="flex min-w-0 flex-1 items-baseline gap-1.5">
                <span className="truncate font-semibold">{member.name}</span>
                {member.studentNo?.trim() && <span className="shrink-0 text-xs font-medium tabular-nums text-slate-500">#{member.studentNo.trim()}</span>}
              </span>
              {current
                ? <span className="shrink-0 rounded-full bg-white px-2 py-1 text-xs font-medium text-indigo-700">当前组员</span>
                : <svg aria-hidden="true" className="shrink-0 text-slate-400" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="m9 6 6 6-6 6" /></svg>}
            </button>;
          })}
        </div>
      </div>
    </dialog>
    </>
  );
}
