// Smart-home panel (F15-01 / WU-152 / WU-176 / WU-177): simulated actuator states, owner-only manual controls,
// rule enable/disable switches, a field-by-field rule form (create/edit single-action rules), rule delete with
// confirmation, JSON editing/import and recent rule executions. Polls every 5 s while online; reads write no audit.
import { useCallback, useEffect, useRef, useState, type ChangeEvent } from 'react';
import type { SmartCommand, SmartHomeSnapshot, SmartRule } from '@hearth/protocol';
import { useSession } from '../lib/session.tsx';
import {
  SMART_DEVICE_COMMANDS, SMART_RULE_MAX_ACTIONS, SMART_SEVERITY_OPTIONS, SMART_TRIGGER_TYPE_OPTIONS, buildSmartRuleFromForm,
  canEditSmartRuleViaForm, checkSmartRulesFile, describeSmartDevice, describeSmartExecution, describeSmartRule,
  emptySmartFormAction, emptySmartRuleForm, parseSmartRulesJson, serializeSmartHomeSnapshot, serializeSmartRules, smartCommandsForDevice,
  smartRuleFormFromRule, summarizeSmartHome, withoutSmartRule, type SmartRuleForm, type SmartRuleFormAction,
} from '../lib/smartHome.ts';
import { Card } from './Card.tsx';

export function SmartHomePanel() {
  const session = useSession();
  const { link, role, smartHome, smartCommand, updateSmartRules, resetSmartHome } = session;
  const [data, setData] = useState<SmartHomeSnapshot | undefined>(undefined);
  const [error, setError] = useState<string | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [ruleDraft, setRuleDraft] = useState<string | null>(null);
  const [ruleError, setRuleError] = useState<string | undefined>(undefined);
  const [ruleForm, setRuleForm] = useState<SmartRuleForm | null>(null);
  const [editingRuleId, setEditingRuleId] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | undefined>(undefined);
  const [confirmReset, setConfirmReset] = useState(false);
  const ticket = useRef(0);
  const rulePicker = useRef<HTMLInputElement>(null);

  const load = useCallback((): void => {
    const mine = ++ticket.current;
    setBusy(true);
    smartHome()
      .then((next) => {
        if (ticket.current !== mine) return;
        setData(next);
        setError(undefined);
      })
      .catch((cause: unknown) => {
        if (ticket.current !== mine) return;
        setError(cause instanceof Error ? cause.message : '智能家居状态读取失败');
      })
      .finally(() => {
        if (ticket.current === mine) setBusy(false);
      });
  }, [smartHome]);

  useEffect(() => {
    if (link !== 'online') return;
    load();
    const timer = window.setInterval(load, 5000);
    return () => {
      window.clearInterval(timer);
      ticket.current += 1;
    };
  }, [link, load]);

  const owner = role === 'owner';
  const command = (deviceId: string, cmd: SmartCommand): void => {
    if (busy) return;
    setBusy(true);
    smartCommand(deviceId, cmd)
      .then((answer) => {
        setData((current) => current === undefined
          ? current
          : { ...current, devices: current.devices.map((device) => (device.id === answer.device.id ? answer.device : device)) });
        setError(undefined);
      })
      .catch((cause: unknown) => setError(cause instanceof Error ? cause.message : '设备指令失败'))
      .finally(() => setBusy(false));
  };
  const toggleRule = (rule: SmartRule): void => {
    if (!data || busy) return;
    const rules = data.rules.map((entry) => (entry.id === rule.id ? { ...entry, enabled: !entry.enabled } : entry));
    setBusy(true);
    updateSmartRules(rules)
      .then((next) => {
        setData(next);
        setRuleDraft((draft) => (draft === null ? null : serializeSmartRules(next.rules)));
        setError(undefined);
      })
      .catch((cause: unknown) => setError(cause instanceof Error ? cause.message : '规则更新失败'))
      .finally(() => setBusy(false));
  };
  const openRulesEditor = (): void => {
    if (!data) return;
    setRuleError(undefined);
    setRuleDraft(serializeSmartRules(data.rules));
  };
  const closeRulesEditor = (): void => {
    setRuleDraft(null);
    setRuleError(undefined);
  };
  const openRuleForm = (): void => {
    if (!data) return;
    setFormError(undefined);
    setEditingRuleId(null);
    setConfirmDeleteId(null);
    setRuleForm(emptySmartRuleForm(data.devices, data.rules));
  };
  const closeRuleForm = (): void => {
    setRuleForm(null);
    setEditingRuleId(null);
    setFormError(undefined);
  };
  const editRule = (rule: SmartRule): void => {
    if (!canEditSmartRuleViaForm(rule)) return;
    setFormError(undefined);
    setConfirmDeleteId(null);
    setEditingRuleId(rule.id);
    setRuleForm(smartRuleFormFromRule(rule));
  };
  const deleteRule = (ruleId: string): void => {
    if (!data || busy) return;
    setBusy(true);
    setError(undefined);
    updateSmartRules(withoutSmartRule(data.rules, ruleId))
      .then((next) => {
        setData(next);
        setConfirmDeleteId(null);
        if (editingRuleId === ruleId) {
          setRuleForm(null);
          setEditingRuleId(null);
          setFormError(undefined);
        }
        setRuleDraft((draft) => (draft === null ? null : serializeSmartRules(next.rules)));
      })
      .catch((cause: unknown) => setError(cause instanceof Error ? cause.message : '规则删除失败'))
      .finally(() => setBusy(false));
  };
  const patchRuleForm = (patch: Partial<SmartRuleForm>): void => {
    setRuleForm((now) => (now === null ? now : { ...now, ...patch }));
  };
  const patchFormAction = (index: number, patch: Partial<SmartRuleFormAction>): void => {
    setRuleForm((now) => (now === null ? now : {
      ...now,
      actions: now.actions.map((action, i) => (i === index
        ? { deviceId: patch.deviceId ?? action.deviceId, command: patch.command ?? action.command }
        : action)),
    }));
  };
  const selectFormActionDevice = (index: number, deviceId: string): void => {
    if (!data) return;
    const commands = smartCommandsForDevice(data.devices, deviceId);
    setRuleForm((now) => {
      if (now === null) return now;
      return {
        ...now,
        actions: now.actions.map((action, i) => (i === index
          ? {
            deviceId,
            command: commands.some((item) => item.command === action.command)
              ? action.command
              : (commands[0]?.command ?? action.command),
          }
          : action)),
      };
    });
  };
  const addFormAction = (): void => {
    if (!data) return;
    setRuleForm((now) => (now === null || now.actions.length >= SMART_RULE_MAX_ACTIONS
      ? now
      : { ...now, actions: [...now.actions, emptySmartFormAction(data.devices)] }));
  };
  const removeFormAction = (index: number): void => {
    setRuleForm((now) => (now === null || now.actions.length <= 1
      ? now
      : { ...now, actions: now.actions.filter((_, i) => i !== index) }));
  };
  const saveRuleForm = (): void => {
    if (!data || ruleForm === null || busy) return;
    if (editingRuleId === null && data.rules.length >= 64) {
      setFormError('规则最多 64 条，请先编辑或删除现有规则');
      return;
    }
    const built = buildSmartRuleFromForm(ruleForm, data.devices, data.rules, editingRuleId);
    if (!built.ok) {
      setFormError(built.error);
      return;
    }
    const nextRules = editingRuleId === null
      ? [...data.rules, built.rule]
      : data.rules.map((rule) => (rule.id === editingRuleId ? built.rule : rule));
    setBusy(true);
    setFormError(undefined);
    updateSmartRules(nextRules)
      .then((next) => {
        setData(next);
        setRuleForm(null);
        setEditingRuleId(null);
        setRuleDraft((draft) => (draft === null ? null : serializeSmartRules(next.rules)));
        setError(undefined);
      })
      .catch((cause: unknown) => setFormError(cause instanceof Error ? cause.message : '规则保存失败'))
      .finally(() => setBusy(false));
  };
  const onRuleFile = (event: ChangeEvent<HTMLInputElement>): void => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    const check = checkSmartRulesFile(file);
    if (!check.ok) {
      setError(check.error);
      return;
    }
    setBusy(true);
    setError(undefined);
    file.text()
      .then((text) => {
        const parsed = parseSmartRulesJson(text);
        setRuleDraft(parsed.ok ? serializeSmartRules(parsed.rules) : text);
        setRuleError(parsed.ok ? undefined : parsed.error);
      })
      .catch((cause: unknown) => setError(cause instanceof Error ? cause.message : '规则文件读取失败'))
      .finally(() => setBusy(false));
  };
  const saveRules = (): void => {
    if (ruleDraft === null || busy) return;
    const parsed = parseSmartRulesJson(ruleDraft);
    if (!parsed.ok) {
      setRuleError(parsed.error);
      return;
    }
    setBusy(true);
    setRuleError(undefined);
    updateSmartRules(parsed.rules)
      .then((next) => {
        setData(next);
        setRuleDraft(null);
        setError(undefined);
      })
      .catch((cause: unknown) => setRuleError(cause instanceof Error ? cause.message : '规则保存失败'))
      .finally(() => setBusy(false));
  };
  const exportRules = (): void => {
    if (!data) return;
    const blob = new Blob([serializeSmartRules(data.rules)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'smart-home-rules.json';
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  const exportSnapshot = (): void => {
    if (!data) return;
    const blob = new Blob([serializeSmartHomeSnapshot(data)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'smart-home-snapshot.json';
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  const resetState = (): void => {
    if (busy || !data) return;
    setBusy(true);
    resetSmartHome()
      .then((next) => {
        setData(next);
        setConfirmReset(false);
        setRuleDraft(null);
        setRuleError(undefined);
        setRuleForm(null);
        setEditingRuleId(null);
        setConfirmDeleteId(null);
        setFormError(undefined);
        setError(undefined);
      })
      .catch((cause: unknown) => setError(cause instanceof Error ? cause.message : '重置智能家居状态失败'))
      .finally(() => setBusy(false));
  };

  const counts = data === undefined ? undefined : summarizeSmartHome(data);
  return (
    <Card
      title="智能家居联动"
      action={counts === undefined ? undefined : <span className="count">{counts.devices} 设备 / {counts.enabled} 规则</span>}
    >
      <p className="hint">
        网关本地规则在告警触发时联动开灯、关气与窗帘（F15-01）。执行器为内置模拟设备（driver: virtual），未连接真实 Matter/HomeKit 设备；
        {owner ? '可手动控制设备、启停规则、用表单新建/编辑单动作规则或编辑规则 JSON、两步确认删除规则与重置状态，规则内容也可由配置/API 维护。' : '仅 owner 可手动控制设备、启停规则或重置状态。'}
        设备状态、规则与最近执行保存在网关数据目录的 smart-home-state.json（配置未关闭持久化时），重启后恢复；任何角色可导出规则或完整状态 JSON（owner 重置需两步确认，仅清设备状态/执行记录并保留规则）。
        {busy ? ' 处理中……' : ''}
      </p>
      {error !== undefined && <p className="hint bad">{error}</p>}
      {data === undefined ? (
        error === undefined && <p className="hint">尚未读取到智能家居状态（未配置设备时列表为空）。</p>
      ) : (
        <>
          <p className="hint">
            状态时间 {data.at}：模拟执行器，设备 {counts?.devices ?? 0} 个，规则 {counts?.rules ?? 0} 条（启用 {counts?.enabled ?? 0}），最近执行 {counts?.executions ?? 0} 条。
          </p>
          <b>设备</b>
          {data.devices.length === 0 ? (
            <p className="hint">尚未配置智能家居设备。</p>
          ) : (
            <ul className="family-reasons">
              {data.devices.map((device) => (
                <li key={device.id}>
                  {describeSmartDevice(device)}
                  {owner && (
                    <>
                      {' '}
                      {SMART_DEVICE_COMMANDS[device.kind].map((item) => (
                        <button key={item.command} type="button" disabled={busy} onClick={() => command(device.id, item.command)}>
                          {item.label}
                        </button>
                      ))}
                    </>
                  )}
                </li>
              ))}
            </ul>
          )}
          <b>联动规则</b>
          {data.rules.length === 0 ? (
            <p className="hint">尚未配置联动规则。</p>
          ) : (
            <ul className="family-reasons">
              {data.rules.map((rule) => (
                <li key={rule.id}>
                  {describeSmartRule(rule)}
                  {owner && (
                    <>
                      {' '}
                      <button type="button" disabled={busy} onClick={() => toggleRule(rule)}>
                        {rule.enabled ? '停用' : '启用'}
                      </button>
                      <button
                        type="button"
                        disabled={busy || !canEditSmartRuleViaForm(rule)}
                        title={canEditSmartRuleViaForm(rule) ? '用规则表单编辑此规则' : '规则动作数超出表单上限（最多 8 个），请用规则 JSON 编辑'}
                        onClick={() => editRule(rule)}
                      >
                        编辑
                      </button>
                      {confirmDeleteId === rule.id ? (
                        <>
                          <button type="button" disabled={busy} onClick={() => deleteRule(rule.id)}>确认删除</button>
                          <button type="button" disabled={busy} onClick={() => setConfirmDeleteId(null)}>取消</button>
                        </>
                      ) : (
                        <button type="button" disabled={busy} onClick={() => setConfirmDeleteId(rule.id)}>删除</button>
                      )}
                    </>
                  )}
                </li>
              ))}
            </ul>
          )}
          {owner && (
            <div className="box">
              <b>规则表单（{editingRuleId === null ? '逐字段新建' : `编辑 ${editingRuleId}`}）</b>
              <div className="row wrap">
                {ruleForm === null ? (
                  <button type="button" disabled={busy || data.devices.length === 0} onClick={openRuleForm}>表单新建规则</button>
                ) : (
                  <button type="button" disabled={busy} onClick={closeRuleForm}>收起表单</button>
                )}
                {data.devices.length === 0 && <span className="hint">尚无设备，需先在网关配置智能家居设备后才能通过表单添加规则。</span>}
              </div>
              {ruleForm !== null && (
                <div className="box">
                  <div className="row wrap">
                    <label className="field">
                      <span>规则 ID</span>
                      <input type="text" aria-label="规则 ID" value={ruleForm.id} disabled={busy} onChange={(event) => patchRuleForm({ id: event.target.value })} />
                    </label>
                    <label className="field">
                      <span>名称</span>
                      <input type="text" aria-label="规则名称" value={ruleForm.name} disabled={busy} onChange={(event) => patchRuleForm({ name: event.target.value })} />
                    </label>
                    <label className="field">
                      <span>触发类型</span>
                      <select aria-label="触发类型" value={ruleForm.triggerType} disabled={busy} onChange={(event) => patchRuleForm({ triggerType: event.target.value as SmartRuleForm['triggerType'] })}>
                        {SMART_TRIGGER_TYPE_OPTIONS.map((item) => <option key={item.value} value={item.value}>{item.label}</option>)}
                      </select>
                    </label>
                    <label className="field">
                      <span>最低等级</span>
                      <select aria-label="最低等级" value={ruleForm.minSeverity} disabled={busy} onChange={(event) => patchRuleForm({ minSeverity: event.target.value as SmartRuleForm['minSeverity'] })}>
                        <option value="">不限</option>
                        {SMART_SEVERITY_OPTIONS.map((item) => <option key={item.value} value={item.value}>{item.label}</option>)}
                      </select>
                    </label>
                    <label className="field">
                      <span>房间 ID（可选）</span>
                      <input type="text" aria-label="房间 ID" value={ruleForm.roomId} disabled={busy} placeholder="如 living" onChange={(event) => patchRuleForm({ roomId: event.target.value })} />
                    </label>
                    {ruleForm.actions.map((action, index) => (
                      <div key={index} className="row wrap">
                        <label className="field">
                          <span>动作 {index + 1} 设备</span>
                          <select aria-label="设备" value={action.deviceId} disabled={busy} onChange={(event) => selectFormActionDevice(index, event.target.value)}>
                            {data.devices.map((device) => <option key={device.id} value={device.id}>{device.name}（{device.id}）</option>)}
                          </select>
                        </label>
                        <label className="field">
                          <span>动作 {index + 1} 指令</span>
                          <select aria-label="指令" value={action.command} disabled={busy} onChange={(event) => patchFormAction(index, { command: event.target.value as SmartCommand })}>
                            {smartCommandsForDevice(data.devices, action.deviceId).map((item) => <option key={item.command} value={item.command}>{item.label}</option>)}
                          </select>
                        </label>
                        <button type="button" disabled={busy || ruleForm.actions.length <= 1} aria-label={`移除动作 ${index + 1}`} onClick={() => removeFormAction(index)}>
                          移除动作
                        </button>
                      </div>
                    ))}
                    <label className="field">
                      <span>冷却（秒，可空）</span>
                      <input type="text" aria-label="冷却秒" inputMode="numeric" value={ruleForm.cooldownS} disabled={busy} placeholder="留空不冷却" onChange={(event) => patchRuleForm({ cooldownS: event.target.value })} />
                    </label>
                    <label className="switch">
                      <input type="checkbox" aria-label="启用规则" checked={ruleForm.enabled} disabled={busy} onChange={(event) => patchRuleForm({ enabled: event.target.checked })} />
                      启用
                    </label>
                  </div>
                  <div className="row wrap">
                    <button type="button" className="primary" disabled={busy || data.devices.length === 0} onClick={saveRuleForm}>
                      {editingRuleId === null ? '添加规则并保存' : '保存规则修改'}
                    </button>
                    <button type="button" disabled={busy || ruleForm.actions.length >= SMART_RULE_MAX_ACTIONS} aria-label="添加动作" onClick={addFormAction}>
                      添加动作（{ruleForm.actions.length}/{SMART_RULE_MAX_ACTIONS}）
                    </button>
                    <button type="button" disabled={busy} onClick={closeRuleForm}>取消</button>
                  </div>
                  {formError !== undefined && <p className="hint bad">{formError}</p>}
                  <p className="hint">表单每条规则支持 1–8 个动作（逐动作选择设备与指令，可添加/移除；触发类型/最低等级/房间 + 冷却）；新建时追加到末尾、编辑时按 ID 替换，保存均整表替换并由网关校验写审计；更复杂组合可用下方 JSON 编辑。</p>
                </div>
              )}
              <b>规则 JSON 编辑</b>
              <div className="row wrap">
                {ruleDraft === null && (
                  <button type="button" disabled={busy} onClick={openRulesEditor}>编辑规则 JSON</button>
                )}
                <button type="button" disabled={busy} onClick={() => rulePicker.current?.click()}>从文件载入规则</button>
                <input
                  ref={rulePicker}
                  type="file"
                  accept=".json,application/json"
                  disabled={busy}
                  style={{ display: 'none' }}
                  onChange={onRuleFile}
                />
              </div>
              {ruleDraft !== null && (
                <>
                  <textarea
                    aria-label="联动规则 JSON"
                    rows={10}
                    value={ruleDraft}
                    disabled={busy}
                    spellCheck={false}
                    onChange={(event) => setRuleDraft(event.target.value)}
                  />
                  <div className="row wrap">
                    <button type="button" className="primary" disabled={busy} onClick={saveRules}>保存规则 JSON</button>
                    <button type="button" disabled={busy} onClick={closeRulesEditor}>取消</button>
                  </div>
                  {ruleError !== undefined && <p className="hint bad">{ruleError}</p>}
                  <p className="hint">保存时以 {'{ rules }'} 整表替换（最多 64 条）；设备引用与指令兼容性由网关校验。</p>
                </>
              )}
            </div>
          )}
          <b>最近执行（最新在前）</b>
          {data.executions.length === 0 ? (
            <p className="hint">尚无规则执行记录。</p>
          ) : (
            <ul className="family-reasons">
              {data.executions.slice(0, 10).map((entry) => (
                <li key={entry.id} className={entry.ok ? undefined : 'bad'}>
                  {describeSmartExecution(entry)}
                </li>
              ))}
            </ul>
          )}
        </>
      )}
      <div className="row wrap">
        <button type="button" disabled={busy} onClick={load}>{busy ? '刷新中……' : '刷新智能家居状态'}</button>
        <button type="button" disabled={busy || data === undefined} onClick={exportRules}>导出规则 JSON</button>
        <button type="button" disabled={busy || data === undefined} onClick={exportSnapshot}>导出状态快照 JSON</button>
        {owner && (confirmReset ? (
          <>
            <button type="button" disabled={busy} onClick={resetState}>确认重置状态</button>
            <button type="button" disabled={busy} onClick={() => setConfirmReset(false)}>取消重置</button>
          </>
        ) : (
          <button type="button" disabled={busy || data === undefined} onClick={() => setConfirmReset(true)}>重置状态</button>
        ))}
      </div>
    </Card>
  );
}
