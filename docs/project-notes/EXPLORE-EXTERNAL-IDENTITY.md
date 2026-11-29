# 探究空间外链接入学生信息

教师在 ClassNode 的「添加探究网页」或「编辑探究网页」中选择「在课堂内嵌入」，按需打开「共享姓名」和「共享学号」。配置仅作用于这条外链。学生个人身份进入课堂后，打开探究空间即可发起握手。小组整体身份和新标签页打开方式没有个人信息。

## 可交给网页制作工具的提示词

> 给我的 HTTPS 教学网页加入 ClassNode 探究空间接入。网页在 iframe 内时尽早监听 message。收到直接父窗口发出的 classnode:identity-hello v1 后，用浏览器提供的 HTTPS event.origin 作为精确目标，向 window.parent 发送 classnode:identity-request v1，带上新的 requestId。回应必须来自同一父窗口和同一来源，且 requestId 必须匹配。把收到的字符串姓名和学号填入表单，保留学号前导零。未收到数据、收到空响应或独立打开时，继续允许手动输入。数据只用于当前表单，避免写入网址、日志、分析平台或持久存储。自动填入的数据不能用作账号登录凭证。

## 消息示例

课堂来源由握手自动识别。请让网页在自身加载完成前挂好监听。若要兼容没有问候消息的旧版 ClassNode，可以在已知课堂来源时直接调用 `requestClassNodeProfile`。

```js
function requestClassNodeProfile(classroomOrigin, applyProfile) {
  if (window.parent === window) return;
  const requestId = Array.from(crypto.getRandomValues(new Uint8Array(16)), n =>
    n.toString(16).padStart(2, '0')).join('');
  const stop = () => {
    window.removeEventListener('message', receive);
    clearTimeout(timeout);
  };
  const receive = event => {
    const message = event.data;
    if (event.source !== window.parent || event.origin !== classroomOrigin ||
        message?.type !== 'classnode:identity' || message.version !== 1 ||
        message.requestId !== requestId) return;
    stop();
    if (message.profile) applyProfile(message.profile);
  };
  window.addEventListener('message', receive);
  const timeout = setTimeout(stop, 16000);
  window.parent.postMessage({
    type: 'classnode:identity-request', version: 1, requestId,
  }, classroomOrigin);
}

if (window.parent !== window) {
  function receiveHello(event) {
    if (event.source !== window.parent || !event.origin.startsWith('https://') ||
        event.data?.type !== 'classnode:identity-hello' || event.data.version !== 1) return;
    window.removeEventListener('message', receiveHello);
    requestClassNodeProfile(event.origin, profile => {
      if (typeof profile.name === 'string') document.querySelector('#name').value = profile.name;
      if (typeof profile.studentNo === 'string') document.querySelector('#studentNo').value = profile.studentNo;
    });
  }
  window.addEventListener('message', receiveHello);
}
```

请在目标表单加载后执行示例，并按实际表单调整字段选择器。ClassNode 可能回复 `profile: null`，例如教师未启用共享或学生以小组整体身份进入。学号未录入时可能返回 `studentNo: null`。只共享一项时，另一项不会出现在回应中。
