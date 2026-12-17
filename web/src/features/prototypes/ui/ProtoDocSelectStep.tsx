/** 原型需求草稿：第一步选择原型/画板/落库方式。 */
import { Alert, Button, Checkbox, Empty, Input, Segmented, Select, Space, Spin } from 'antd';
import { InfoCircleOutlined, SearchOutlined } from '@ant-design/icons';

export default function ProtoDocSelectStep(props: any) {
  const {
    restoreCandidate, resumeDraft, discardRestoreCandidate, protoId, boardsLoading, choosePrototype, prototypes,
    boards, selectedIds, setSelectedIds, allSelected, boardFilter, setBoardFilter, matchedBoards,
    docs, mode, setMode, targetId, setTargetId, selectedPrototype, docName, setDocName,
    generatePoints, setGeneratePoints, targetMismatch, targetMixed, prototypeDocs, prototypeNamesOfIds, targetDocPrototypes, switchToCreateDoc, applyPrototypeTarget, duplicateDoc,
  } = props;
  return (
<div className="proto-draft-select">
          {restoreCandidate && (
            <Alert
              type="info"
              showIcon
              className="proto-draft-preview-alert"
              message={`上次草稿尚未落库：${restoreCandidate.scope?.prototype_name || '原型'} · ${restoreCandidate.points?.sections?.length || 0} 个章节`}
              description="继续编辑不会重新消耗模型额度；确认落库或全部跳过后不再提示。"
              action={(
                <Space size={4}>
                  <Button size="small" type="primary" onClick={() => resumeDraft(restoreCandidate)}>继续编辑</Button>
                  <Button size="small" onClick={discardRestoreCandidate}>忽略</Button>
                </Space>
              )}
            />
          )}
          <div className="proto-draft-field">
            <div className="proto-draft-label">选择原型</div>
            <Select
              style={{ width: '100%' }}
              placeholder="选择原型"
              value={protoId ?? undefined}
              loading={boardsLoading && !protoId}
              onChange={choosePrototype}
              options={prototypes.map((prototype: any) => ({ value: prototype.id, label: `${prototype.name}（${prototype.board_count} 画板）` }))}
            />
          </div>
          <div className="proto-draft-field">
            <div className="proto-draft-label">
              <span>参与生成的画板{boards.length > 0 && <span className="proto-draft-label-hint">· 已选 {selectedIds.length}/{boards.length}</span>}</span>
              {boards.length > 0 && (
                <Space size={4}>
                  <Button size="small" type="link" disabled={allSelected} onClick={() => setSelectedIds(boards.map((board: any) => board.id))}>
                    全选
                  </Button>
                  <Button size="small" type="link" disabled={!selectedIds.length} onClick={() => setSelectedIds([])}>
                    清空
                  </Button>
                </Space>
              )}
            </div>
            {boards.length > 6 && (
              <Input
                className="proto-draft-board-search"
                allowClear
                prefix={<SearchOutlined />}
                value={boardFilter}
                onChange={(event) => setBoardFilter(event.target.value)}
                placeholder="搜索画板"
              />
            )}
            {boardsLoading ? (
              <div className="proto-draft-boards-loading"><Spin size="small" /> 加载画板中…</div>
            ) : boards.length ? (
              matchedBoards.length ? (
                <Checkbox.Group
                  className="proto-draft-boards"
                  value={selectedIds}
                  onChange={(values) => setSelectedIds(values as number[])}
                  options={matchedBoards.map((board: any) => ({ value: board.id, label: board.name }))}
                />
              ) : (
                <div className="proto-draft-boards-empty">没有匹配「{boardFilter.trim()}」的画板</div>
              )
            ) : (
              <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={protoId ? '该原型暂无画板' : '请先选择原型'} />
            )}
          </div>
          <div className="proto-draft-field">
            <div className="proto-draft-label">落库方式</div>
            {docs.length ? (
              <>
                <Segmented
                  block
                  value={mode}
                  onChange={(value) => setMode(value as 'append' | 'create')}
                  options={[
                    { value: 'append', label: '更新已有文档' },
                    { value: 'create', label: '新建文档' },
                  ]}
                />
                {mode === 'append' ? (
                  <>
                    <Select
                      style={{ width: '100%' }}
                      value={targetId ?? undefined}
                      onChange={setTargetId}
                      options={docs.map((doc: any) => ({
                        value: doc.id,
                        label: selectedPrototype && (doc.prototype_ids || []).includes(selectedPrototype.id)
                          ? `${doc.name}（本原型）`
                          : doc.name,
                      }))}
                      placeholder="选择要更新的需求文档"
                    />
                    <div className="proto-draft-hint">
                      <InfoCircleOutlined />
                      <span>与已有章节匹配上的草稿章节会默认更新原章节，不再重复追加</span>
                    </div>
                  </>
                ) : (
                  <Input
                    value={docName}
                    maxLength={120}
                    onChange={(event) => setDocName(event.target.value)}
                    placeholder="默认为「原型名 + 需求」"
                  />
                )}
              </>
            ) : (
              <Input value={docName} maxLength={120} onChange={(event) => setDocName(event.target.value)} placeholder="默认为「原型名 + 需求」" />
            )}
            {mode === 'create' && docs.length > 0 && selectedPrototype && !prototypeDocs.length && (
              <div className="proto-draft-hint">
                <InfoCircleOutlined />
                <span>项目中还没有由「{selectedPrototype.name}」生成的文档。为避免与其他原型的内容混写，默认新建文档。</span>
              </div>
            )}
            {targetMismatch && (
              <div className="proto-draft-hint is-warning">
                <InfoCircleOutlined />
                <span>
                  该文档由「{prototypeNamesOfIds(targetDocPrototypes)}」原型生成，与当前原型「{selectedPrototype?.name}」不一致，不能写入。
                </span>
                <Button size="small" type="link" onClick={switchToCreateDoc}>改为新建文档</Button>
                {prototypeDocs.length > 0 && (
                  <Button size="small" type="link" onClick={() => applyPrototypeTarget(docs, selectedPrototype)}>
                    切换到本原型文档
                  </Button>
                )}
              </div>
            )}
            {targetMixed && !targetMismatch && (
              <div className="proto-draft-hint is-warning">
                <InfoCircleOutlined />
                <span>
                  该文档已混入多个原型（{prototypeNamesOfIds(targetDocPrototypes)}）的章节；继续更新会保持混合状态，建议新建文档重新生成。
                </span>
                <Button size="small" type="link" onClick={switchToCreateDoc}>改为新建文档</Button>
              </div>
            )}
            {duplicateDoc && (
              <div className="proto-draft-hint is-warning">
                <InfoCircleOutlined />
                <span>已存在同名文档「{duplicateDoc.name}」，建议改为更新该文档，避免产生两份同名需求</span>
                <Button
                  size="small"
                  type="link"
                  onClick={() => {
                    setMode('append');
                    setTargetId(duplicateDoc.id);
                  }}
                >
                  改为更新
                </Button>
              </div>
            )}
            <Checkbox
              className="proto-draft-points-toggle"
              checked={generatePoints}
              onChange={(event) => setGeneratePoints(event.target.checked)}
            >
              按章节生成需求点
              <span className="proto-draft-label-hint">每个章节对应一个需求点；更新章节会同步已有需求点的标题与描述</span>
            </Checkbox>
          </div>
          <div className="proto-draft-note">
            <InfoCircleOutlined />
            <span>AI 只产出草稿：预览确认后才写入需求文档，章节自动绑定来源画板。</span>
          </div>
        </div>
  );
}
