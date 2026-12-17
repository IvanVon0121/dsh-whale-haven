import { BOOK_LIMITS, BOOK_UPLOAD_MAX_BYTES, uploadSizeLabel } from '../domain/BookLimits.js';
import { useState } from 'react';
import type { BookShelfView } from '../contracts.js';
import type { WhaleController } from './WhaleController.js';

export function BookShelf({ books, controller, pending, modelAvailable }: { books?: BookShelfView; controller: WhaleController; pending: boolean; modelAvailable: boolean }) {
  const [reading, setReading] = useState<{id:string;digest?:string;text:string;label:string}>(), [error, setError] = useState(''), [removing, setRemoving] = useState<string>(), [importing, setImporting] = useState(false), [modelReading, setModelReading] = useState(false);
  return <section className="wh-soft-card wh-stack wh-bookshelf" aria-label="共读书架">
    <div className="wh-row wh-spread"><div><h2>一起，读几页。</h2><p className="wh-note">PDF 留在本机，记住页码，下次接着读。</p></div><label className="wh-book-upload"><span>＋ 添加 PDF</span><input type="file" accept=".pdf,application/pdf" aria-label="添加 PDF 到共读书架" disabled={pending} onChange={async event => {
      const file = event.target.files?.[0]; event.target.value = ''; if (!file) return; setError('');
      if (file.size > BOOK_UPLOAD_MAX_BYTES) { setError(`PDF 超过 ${uploadSizeLabel}，请分卷后导入。`); return; }
      setImporting(true); try { await controller.importPdf(file); } finally { setImporting(false); }
    }} /></label></div>
    {importing && <button onClick={() => void controller.cancelPdf()}>取消 PDF 导入</button>}
    {modelReading && <button onClick={() => void controller.cancelChat()}>停止这次共读</button>}
    {error && <p role="alert" className="wh-danger">{error}</p>}
    {!books?.items.length && <p className="wh-note">可读带文字的 PDF；扫描书需先识别文字。网页正文和文字笔记也可以从下面加入共读。</p>}
    {books?.items.map(book => <article className="wh-book-card wh-stack" key={book.id}>
      <div className="wh-row wh-spread"><h3>{book.title}</h3><span className="wh-chip">{book.kind === 'pdf' ? 'PDF' : '文字'} · {book.pageCount} {book.kind === 'pdf' ? '页' : '段'}</span></div>
      <div className="wh-row wh-spread"><span className="wh-note">{book.finished ? '这一份已经读完了' : `读到第 ${book.page} ${book.kind === 'pdf' ? '页' : '段'}${book.offset ? '，本页继续' : ''}`}</span><label className="wh-check"><input type="checkbox" checked={book.autoRead} disabled={pending} onChange={event => void controller.act({ type: 'book.configure', id: book.id, autoRead: event.target.checked })} />空闲时接着读</label></div>
      {book.lastRead && <div className="wh-book-last"><span className="wh-note">上次 · {book.lastRead.label}</span><p>{book.lastRead.summary || book.lastRead.excerpt.replace(/^\[第[^\n]+\]\n/gm, '').replace(/\s+/g, ' ').slice(0, 140)}</p><small>{book.lastRead.summary ? '小鲸鱼笔记' : '原文摘录'}</small></div>}
      {book.next && <details><summary className="wh-note">这次读哪里 · {book.next.label}</summary><pre className="wh-book-excerpt">{book.next.text}</pre></details>}
      <div className="wh-row"><button disabled={pending || book.finished} onClick={() => void controller.act({ type: 'book.read', id: book.id, mode: 'local', expectedDigest: book.next?.digest })}>读下一小段</button><button className="wh-primary" disabled={pending || book.finished || !modelAvailable} onClick={() => setReading({id:book.id,digest:book.next?.digest,text:book.next?.text ?? '',label:book.next?.label ?? ''})}>让小鲸鱼讲讲</button><button className="wh-link" disabled={pending} onClick={() => { setRemoving(book.id); }}>移除</button></div>
      {removing === book.id && <div className="wh-row"><span className="wh-note">移除这份材料及阅读记录？</span><button onClick={() => setRemoving(undefined)}>保留</button><button className="wh-danger" disabled={pending} onClick={() => { setRemoving(undefined); void controller.act({ type: 'book.remove', id: book.id }); }}>确认移除</button></div>}
    </article>)}
    {reading && <div className="wh-soft-card wh-stack" role="dialog" aria-label="确认共读内容"><h3>一起读这一小段？</h3><span className="wh-note">{reading.label}</span><pre className="wh-book-excerpt">{reading.text}</pre><p className="wh-note">把上面预览的最多 {BOOK_LIMITS.readPages} 页、{BOOK_LIMITS.readCharacters.toLocaleString('en-US')} 字符发给 DSH 当前模型，写一段简短笔记。每次点击调用一次，可能产生费用。</p><div className="wh-row"><button onClick={() => setReading(undefined)}>先不读</button><button className="wh-primary" disabled={pending} onClick={async () => { const {id,digest:expectedDigest} = reading; setReading(undefined); setModelReading(true); try { await controller.act({ type: 'book.read', id, mode: 'model', expectedDigest }); } finally { setModelReading(false); } }}>共读并记笔记</button></div></div>}
  </section>;
}
