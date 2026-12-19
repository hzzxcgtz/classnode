'use client';

import { fieldExample, useEditorGuidance } from '../guidance/context';
import { IconPhoto } from '@tabler/icons-react';
import { useState } from 'react';
import type { WorksheetQuestionNode } from '@/lib/types';
import { worksheetAssetUrl } from '@/lib/worksheet-presentation';
import { TrashIcon } from '../editor-icons';
import { ImageDropOverlay, useImageUpload } from '../use-image-upload';
import { ImageLightbox } from '../image-lightbox';
import {
  categorizeAddItem,
  categorizeAddZone,
  categorizeRemoveItem,
  categorizeRemoveZone,
  placementSet,
  readCategorize,
  renameEntryAt,
  writeCategorize,
  type CategorizeData,
  type ItemEntry,
} from '../worksheet-editor-core';

/** 框的名字（没写时也要能选、能读，所以给一句看得出是哪一个的话）。 */
function zoneLabel(text: string, index: number): string {
  return text.trim() || `框 ${index + 1}（未命名）`;
}

/**
 * 归类题：条目列表 + 框列表 + **每个条目一个「归到哪个框」的下拉**（brief Step 2）。
 *
 * 🔴 **答案是每个条目的归属**（`data.placement`，键是条目 id、值是这个框的 id）——
 * 条目在屏幕上的**先后顺序与答案无关**，服务端判分只读 `placement`。
 *
 * 🔴 **id 是学生作答值里的键**（`assignment: Record<itemId, zoneId>`，规格 §12）：
 * 改文字不碰 id（`renameEntryAt` 只换 `text`）；**永远不要用下标代替它**。
 *
 * ⚠️ 教师侧的 `placement` 与学生的 `assignment` **刻意不同名**（§12 的裁定）：
 * 撞名会让「学生归类答对了」被「响应不得含答案键」的扫描读成「答案泄漏」。
 *
 * 🔴 **删一个框会把它名下的归属一起清掉**（`categorizeRemoveZone`）：留着那些指向
 * 不存在的框的键，服务端会拒绝**整道题**（「每个条目都必须落到一个框里」），
 * 而教师看到的只是某个条目还显示着「已归到框二」。清掉之后它回到「请选择」。
 */
export function CategorizeBody({ node, onDataChange, showAnswer = true }: {
  node: WorksheetQuestionNode;
  onDataChange: (patch: Record<string, unknown>) => void;
  /** 关掉「允许自动评分」时为 `false` ⇒ 答案控件不渲染（题面照常）。 */
  showAnswer?: boolean;
}) {
  const guide = useEditorGuidance();
  const categorize = readCategorize(node);
  const [lightbox, setLightbox] = useState<{ src: string; alt: string } | null>(null);
  const { items, zones, placement } = categorize;
  /** 三个键一起写（条目 + 框 + `placement`）—— 见内核里那一节的纪律 1。 */
  const commit = (next: CategorizeData) => onDataChange(writeCategorize(next.items, next.zones, next.placement));

  return (
    <div className="worksheet-editor-category-layout">
      <div className="worksheet-editor-block">
        <span className="worksheet-editor-block-label">{showAnswer ? '条目与正确分类' : '条目'}</span>
        <div className={`worksheet-editor-options worksheet-editor-category-items${showAnswer ? '' : ' is-collection'}`}>
          {items.map((entry, index) => (
            <CategorizeItemRow
              key={index}
              nodeId={node.id}
              entry={entry}
              index={index}
              zoneId={placement[entry.id] ?? ''}
              zones={zones}
              showAnswer={showAnswer}
              canRemove={items.length > 1}
              onTextChange={text => commit({ ...categorize, items: renameEntryAt(items, index, text) })}
              onPreviewImage={(src, alt) => setLightbox({ src, alt })}
              onImageChange={url => commit({
                ...categorize,
                items: items.map((item, itemIndex) => itemIndex === index
                  ? { ...item, ...(url ? { imageUrl: url } : { imageUrl: undefined }) }
                  : item),
              })}
              onPlacementChange={zoneId => commit({ ...categorize, placement: placementSet(placement, entry.id, zoneId) })}
              onRemove={() => commit(categorizeRemoveItem(categorize, index))}
            />
          ))}
        </div>
        <div className="worksheet-editor-inline-actions">
          <button type="button" className="btn btn-secondary worksheet-editor-add-item" onClick={() => commit(categorizeAddItem(categorize, ''))}>
            ＋ 添加条目
          </button>
        </div>
      </div>

      <div className="worksheet-editor-block">
        <span className="worksheet-editor-block-label">分类框</span>
        <div className="worksheet-editor-options worksheet-editor-category-zones">
          {zones.map((zone, index) => (
            // key 用下标：条目缺 id 时写回会补一个（见 `writeEntries`），用 id 当 key
            // 会让输入框在补 id 的那一刻被重挂载（焦点丢失）。
            <div className="worksheet-editor-category-card" key={index}>
              <div className="worksheet-editor-category-card-head">
                <span>分类框 {index + 1}</span>
              <button
                type="button"
                className="worksheet-editor-icon-button is-danger"
                disabled={zones.length <= 1}
                title={zones.length <= 1 ? '至少保留一个分类框' : '删除分类框，其条目将恢复为未分类'}
                aria-label={`删除${zoneLabel(zone.text, index)}`}
                onClick={() => commit(categorizeRemoveZone(categorize, index))}
              >
                <TrashIcon />
              </button>
              </div>
              <input
                className="input worksheet-editor-option-input worksheet-editor-category-name"
                value={zone.text}
                aria-label={`分类框 ${index + 1} 名称`}
                placeholder={fieldExample(`框 ${index + 1}`, guide?.groups[index])}
                onChange={event => commit({ ...categorize, zones: renameEntryAt(zones, index, event.target.value) })}
              />
              <small>{showAnswer ? `${items.filter(item => placement[item.id] === zone.id).length} 项正确归属` : '学生归类区域'}</small>
            </div>
          ))}
        </div>
        <div className="worksheet-editor-inline-actions">
          <button type="button" className="btn btn-secondary worksheet-editor-add-item" onClick={() => commit(categorizeAddZone(categorize, ''))}>
            ＋ 添加分类框
          </button>
        </div>
      </div>

      {lightbox && <ImageLightbox src={lightbox.src} alt={lightbox.alt} onClose={() => setLightbox(null)} />}
    </div>
  );
}

/** 归类题的单个条目行：文字 + 配图上传/预览/移除 + 正确归属 + 删除。 */
function CategorizeItemRow({ nodeId, entry, index, zoneId, zones, showAnswer, canRemove, onTextChange, onImageChange, onPreviewImage, onPlacementChange, onRemove }: {
  nodeId: string;
  entry: ItemEntry;
  index: number;
  zoneId: string;
  zones: ItemEntry[];
  showAnswer: boolean;
  canRemove: boolean;
  onTextChange: (text: string) => void;
  onImageChange: (url?: string) => void;
  onPreviewImage: (src: string, alt: string) => void;
  onPlacementChange: (zoneId: string) => void;
  onRemove: () => void;
}) {
  const guide = useEditorGuidance();
  const image = useImageUpload(`${nodeId}:categorize:${entry.id || index}`, url => onImageChange(url));
  const zoneExists = zones.some(zone => zone.id === zoneId);
  return (
    <div className={`worksheet-editor-option worksheet-editor-image-row${image.dragging ? ' is-file-over' : ''}`} {...image.dropProps}>
      <input
        className="input worksheet-editor-option-input"
        value={entry.text}
        placeholder={fieldExample(`条目 ${index + 1}`, guide?.mixed[index])}
        onChange={event => onTextChange(event.target.value)}
      />
      {entry.imageUrl && (
        <div className="worksheet-editor-option-image-preview">
          <button
            type="button"
            className="worksheet-editor-image-thumb"
            title="点击查看大图"
            aria-label={`查看条目 ${index + 1} 配图大图`}
            onClick={() => onPreviewImage(worksheetAssetUrl(entry.imageUrl!), `条目 ${index + 1} 配图`)}
          >
            <img src={worksheetAssetUrl(entry.imageUrl)} alt={`条目 ${index + 1} 配图预览`} />
          </button>
          <button
            type="button"
            className="worksheet-editor-image-remove"
            aria-label={`移除条目 ${index + 1} 的图片`}
            title={`移除条目 ${index + 1} 的图片`}
            onClick={() => onImageChange(undefined)}
          />
        </div>
      )}
      <div className="worksheet-editor-option-image-action">
        <label title={entry.imageUrl ? '更换条目配图，也可把图片拖到这一行' : '给条目添加图片，也可把图片拖到这一行'}>
          <input
            type="file"
            accept="image/png,image/jpeg,image/webp"
            disabled={image.uploading}
            aria-label={`给条目 ${index + 1} 上传图片`}
            onChange={event => {
              const file = event.target.files?.[0];
              if (file) void image.upload(file);
              event.target.value = '';
            }}
          />
          {image.uploading ? '…' : <IconPhoto size={14} aria-hidden="true" />}
        </label>
      </div>
      {showAnswer && (
        <select
          className="input worksheet-editor-pair-select"
          value={zoneId}
          aria-label={`「${entry.text.trim() || `条目 ${index + 1}`}」归到哪个框`}
          onChange={event => onPlacementChange(event.target.value)}
        >
          <option value="">请选择</option>
          {zones.map((zone, zoneIndex) => (
            <option key={zone.id} value={zone.id}>{zoneLabel(zone.text, zoneIndex)}</option>
          ))}
          {zoneId && !zoneExists ? (
            <option value={zoneId}>（原分类框已删除）</option>
          ) : null}
        </select>
      )}
      <button
        type="button"
        className="worksheet-editor-icon-button is-danger"
        disabled={!canRemove}
        title={!canRemove ? '至少保留一个条目' : '删除这个条目'}
        aria-label={`删除条目 ${entry.text.trim() || index + 1}`}
        onClick={onRemove}
      >
        <TrashIcon />
      </button>
      {image.dragging && <ImageDropOverlay label={`条目 ${index + 1} 配图`} replacing={Boolean(entry.imageUrl)} />}
      {image.error && <span className="worksheet-editor-option-upload-error" role="alert">{image.error}</span>}
    </div>
  );
}
