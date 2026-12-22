document.body.insertAdjacentHTML('beforeend', `  <dialog class="name-dialog" id="projectDialog" aria-labelledby="projectDialogTitle">
    <form id="projectForm">
      <h2 id="projectDialogTitle">新建项目</h2>
      <label for="projectName">项目名称</label>
      <input id="projectName" name="name" type="text" maxlength="80" placeholder="例如「修伞铺的秘密」" required autofocus>
      <p class="form-error" id="formError" role="alert" hidden></p>
      <div class="form-actions">
        <button class="secondary" id="cancelProject" type="button">取消</button>
        <button class="primary" id="submitProject" type="submit">创建并打开</button>
      </div>
    </form>
  </dialog>
`);
const sidebar = Boolean(document.getElementById('projectToggle'));
const currentId = sidebar ? new URLSearchParams(location.search).get('session') : null;

const $ = id => document.getElementById(id);
const panel = $('projectPanel');
const search = $('projectSearch');
const dialog = $('projectDialog');
const nameInput = $('projectName');
const submit = $('submitProject');
const cancel = $('cancelProject');
const formatter = new Intl.DateTimeFormat('zh-CN', {
  year:'numeric', month:'2-digit', day:'2-digit', hour:'2-digit', minute:'2-digit', hourCycle:'h23',
});
const labels = {
  init:'未开始', collecting:'需求讨论中', drafting:'大纲修改中', collecting_direction:'草稿已保存', refining_outline:'大纲打磨中',
  ready_to_confirm:'大纲待确认', confirmed:'大纲已定稿',
};
let projects = [];
let editing = null;

async function request(path, options) {
  const response = await fetch(path, options);
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || '请求失败');
  return result;
}

function workflowUrl(id) {
  return '/workflow?session=' + encodeURIComponent(id);
}

const tasks = $('projectTasks');
const taskFrames = new Map();
let currentTasks = null;
let hoverTimer;

function cancelHover() {
  clearTimeout(hoverTimer);
}

function discardFrame(entry) {
  clearTimeout(entry.timeout);
  taskFrames.delete(entry.project.session_id);
  entry.frame.remove();
}

function closeTasks() {
  cancelHover();
  const entry = currentTasks;
  if (!entry) return;
  currentTasks = null;
  entry.trigger.setAttribute('aria-expanded','false');
  entry.row.classList.remove('tasks-active');
  entry.frame.hidden = true;
  tasks.hidden = true;
  // 切换项目时保留仍在提交、轮询的实例，任务结束后再释放。
  if (!entry.running) discardFrame(entry);
}

function showTaskError(entry,message) {
  if (currentTasks !== entry) return;
  clearTimeout(entry.timeout);
  entry.frame.hidden = true;
  $('taskLoading').hidden = false;
  $('taskMessage').textContent = message;
  $('retryTasks').hidden = false;
}

function createTaskFrame(project) {
  const frame = document.createElement('iframe');
  const entry = { project, frame, ready:false, running:false };
  taskFrames.set(project.session_id,entry);
  frame.hidden = true;
  frame.src = workflowUrl(project.session_id) + '&view=tasks';
  frame.addEventListener('task-state',({detail}) => {
    if (taskFrames.get(project.session_id) !== entry) return;
    clearTimeout(entry.timeout);
    entry.ready = true;
    entry.running = detail.running;
    if (detail.stage && entry.project.stage !== detail.stage) {
      entry.project.stage = detail.stage;
      updateBadge(entry.row,detail.stage);
    }
    if (entry !== currentTasks) {
      if (!entry.running) discardFrame(entry);
      return;
    }
    $('taskLoading').hidden = true;
    frame.hidden = false;
  });
  frame.addEventListener('task-close',() => {
    if (entry === currentTasks) closeTasks();
  });
  frame.addEventListener('task-error',event => {
    entry.running = false;
    if (entry === currentTasks) showTaskError(entry,event.detail);
    else discardFrame(entry);
  });
  entry.timeout = setTimeout(() => showTaskError(entry,'读取节点状态超时。'),15000);
  tasks.append(frame);
  return entry;
}

function openTasks(project,row) {
  cancelHover();
  if (currentTasks?.row === row) return;
  closeTasks();
  const entry = taskFrames.get(project.session_id) || createTaskFrame(project);
  currentTasks = entry;
  entry.row = row;
  entry.project = project;
  entry.trigger = row.querySelector('.show-tasks');
  entry.trigger.setAttribute('aria-expanded','true');
  row.classList.add('tasks-active');
  entry.frame.title = project.name + ' · 生产任务';
  $('taskProjectName').textContent = $('taskProjectName').title = project.name;
  $('taskLoading').hidden = entry.ready;
  $('taskMessage').textContent = '正在读取节点状态…';
  $('retryTasks').hidden = true;
  entry.frame.hidden = !entry.ready;
  tasks.hidden = false;
}

$('retryTasks')?.addEventListener('click',() => {
  const {project,row} = currentTasks;
  closeTasks();
  openTasks(project,row);
});
$('closeProjectTasks')?.addEventListener('click',closeTasks);
document.addEventListener('click',event => {
  if (tasks && !tasks.contains(event.target) && !event.target.closest('.show-tasks')) closeTasks();
},true);
document.addEventListener('keydown',event => {
  if (event.key === 'Escape') closeTasks();
});

function updateBadge(row,stage) {
  const badge = row.querySelector('.project-status');
  badge.textContent = labels[stage] || '大纲制作中';
  badge.className = 'project-status';
  if (stage !== 'init') badge.classList.add(stage === 'confirmed' ? 'confirmed' : 'active');
}

function makeRow(project) {
  const row = $('projectRow').content.firstElementChild.cloneNode(true);
  const link = row.querySelector('.project-open');
  link.href = workflowUrl(project.session_id);
  const current = project.session_id === currentId;
  if (current) {
    link.setAttribute('aria-current','page');
    row.querySelector('.show-tasks').setAttribute('aria-controls','taskPanel');
    row.querySelector('.show-tasks').removeAttribute('aria-expanded');
    link.addEventListener('click', event => {
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      switchView('overview');
      window.scrollTo(0,0);
      setPanel(false);
    });
  }
  const title = row.querySelector('.project-title');
  title.textContent = title.title = project.name;
  title.addEventListener('pointerenter',event => {
    if (current || event.pointerType === 'touch') return;
    cancelHover();
    hoverTimer = setTimeout(() => openTasks(project,row),250);
  });
  title.addEventListener('pointerleave',cancelHover);
  const trigger = row.querySelector('.show-tasks');
  trigger.setAttribute('aria-label',project.name + ' 的任务栏');
  trigger.addEventListener('click',() => {
    if (current) {
      closeTasks();
      setPanel(false);
      workbench.toggleTasks(true);
    } else if (currentTasks?.row === row) closeTasks();
    else openTasks(project,row);
  });
  updateBadge(row,project.stage);
  const time = row.querySelector('time');
  if (project.updated_at) {
    time.dateTime = project.updated_at;
    time.textContent = formatter.format(new Date(project.updated_at));
    time.title = '最近更新';
  }
  const running = taskFrames.get(project.session_id);
  if (running) {
    running.row = row;
    running.project = project;
  }
  const rename = row.querySelector('.rename-project');
  rename.id = 'rename-' + project.session_id;
  rename.setAttribute('aria-label', '重命名 ' + project.name);
  rename.addEventListener('click', () => openDialog(project));
  return row;
}

function renderProjects() {
  closeTasks();
  const query = search.value.trim().toLocaleLowerCase();
  const visible = projects.filter(project => project.name.toLocaleLowerCase().includes(query));
  $('projectCount').textContent = query ? `${visible.length} 个匹配项目` : `${projects.length} 个项目`;
  $('projectCount').hidden = false;
  search.hidden = !projects.length;
  $('projectList').hidden = !visible.length;
  $('projectMessage').hidden = Boolean(visible.length);
  $('projectMessage').textContent = projects.length ? '没有匹配的项目。' : '还没有项目。点击「新建项目」开始。';
  $('projectList').replaceChildren(...visible.map(makeRow));
}

async function loadProjects() {
  panel.setAttribute('aria-busy', 'true');
  $('projectMessage').hidden = false;
  $('projectMessage').textContent = '正在加载项目…';
  $('retryProjects').hidden = true;
  try {
    projects = await request('/api/projects');
    if (!sidebar) {
      const last = sessionStorage.getItem('workflow-current-project');
      const target = projects.find(item => item.session_id === last) || projects[0];
      if (target) return location.replace(workflowUrl(target.session_id));
      $('newProject').hidden = false;
      $('projectMessage').textContent = '还没有项目。点击「新建项目」开始。';
      return;
    }
    sessionStorage.setItem('workflow-current-project',currentId);
    renderProjects();
    revealCurrent();
  } catch (error) {
    $('projectMessage').textContent = '加载项目失败。' + error.message;
    $('retryProjects').hidden = false;
  } finally {
    panel.setAttribute('aria-busy', 'false');
  }
}

function openDialog(project = null) {
  editing = project;
  $('projectDialogTitle').textContent = project ? '重命名项目' : '新建项目';
  submit.textContent = project ? '保存名称' : '创建并打开';
  nameInput.value = project?.name || '';
  $('formError').hidden = true;
  dialog.showModal();
  nameInput.select();
}

function showNameError(message) {
  $('formError').textContent = message;
  $('formError').hidden = false;
}

$('newProject').addEventListener('click', () => openDialog());
$('retryProjects').addEventListener('click', loadProjects);
search?.addEventListener('input', renderProjects);
function revealCurrent() {
  const row = panel.querySelector('[aria-current]')?.parentElement;
  if (!row || !row.offsetHeight) return;
  const list = $('projectList');
  const top = row.getBoundingClientRect().top - list.getBoundingClientRect().top;
  if (top < 0 || top + row.offsetHeight > list.clientHeight) {
    list.scrollTop += top - (list.clientHeight - row.offsetHeight) / 2;
  }
}
function setPanel(open) {
  panel.classList.toggle('expanded',open);
  $('projectToggle').setAttribute('aria-expanded',String(open));
  if (open) revealCurrent();
}
if (sidebar) {
  const toggle = $('projectToggle');
  toggle.addEventListener('click', () => setPanel(!panel.classList.contains('expanded')));
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && !dialog.open && panel.classList.contains('expanded')) {
      setPanel(false);
      toggle.focus();
    }
  });
  document.addEventListener('project-stage', ({detail}) => {
    const project = projects.find(item => item.session_id === currentId);
    if (project && detail) project.stage = detail;
    const row = panel.querySelector('[aria-current]')?.parentElement;
    if (row && detail) updateBadge(row,detail);
  });
}
cancel.addEventListener('click', () => dialog.close());
dialog.addEventListener('cancel', event => { if (submit.disabled) event.preventDefault(); });
$('projectForm').addEventListener('submit', async event => {
  event.preventDefault();
  if (submit.disabled) return;
  const name = nameInput.value.trim();
  if (!name) {
    showNameError('请输入项目名称。');
    nameInput.focus();
    return;
  }
  const path = editing ? '/api/projects/' + encodeURIComponent(editing.session_id) : '/api/projects';
  submit.disabled = cancel.disabled = nameInput.disabled = true;
  $('formError').hidden = true;
  try {
    const project = await request(path, {
      method: editing ? 'PATCH' : 'POST',
      headers: { 'content-type':'application/json' },
      body: JSON.stringify({ name }),
    });
    if (!editing) {
      location.assign(workflowUrl(project.session_id));
      return;
    }
    if (project.session_id === currentId) setProjectName(project.name);
    // 重命名不改变项目在固定顺序中的位置。
    projects = projects.map(item => item.session_id === project.session_id ? { ...item, ...project } : item);
    renderProjects();
    dialog.close();
    ($('rename-' + project.session_id) || search).focus();
  } catch (error) {
    showNameError(error.message);
  } finally {
    submit.disabled = cancel.disabled = nameInput.disabled = false;
  }
});

loadProjects();
window.addEventListener('pageshow', event => { if (event.persisted) loadProjects(); });
