import { Component, computed, DestroyRef, inject, PLATFORM_ID, signal } from '@angular/core';
import { isPlatformBrowser } from '@angular/common';
import { HttpClient } from '@angular/common/http';
import { firstValueFrom } from 'rxjs';
import { I18n } from '../../core/i18n/i18n';
import { API_URL } from '../../core/app';

interface Photo {
  id: number;
  file: File;
  thumbUrl: string | null;
  state: 'processing' | 'uploading' | 'ready' | 'failed';
  key: string | null;
}

interface WorkerResult {
  file: File;
  thumb: Blob | null;
}

interface Presigned {
  key: string;
  url: string;
}

type PhotoError = 'type' | 'size' | 'count';

const MAX_PHOTOS = 15;
const MAX_SIZE = 20 * 1024 * 1024;
const WORKERS = 2;
const UPLOAD_CONCURRENCY = 4;
const PRESIGN_DELAY = 80;
const ALLOWED_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif'];

@Component({
  selector: 'app-valuation',
  imports: [],
  templateUrl: './valuation.html',
})
export class Valuation {
  protected t = inject(I18n).t;
  private http = inject(HttpClient);
  private apiUrl = inject(API_URL);
  private isBrowser = isPlatformBrowser(inject(PLATFORM_ID));

  protected readonly maxPhotos = MAX_PHOTOS;

  private nextId = 0;
  private queue: Photo[] = [];
  private workers: Worker[] = [];
  private idle: Worker[] = [];

  private pendingUpload: number[] = [];
  private presignTimer: ReturnType<typeof setTimeout> | null = null;
  private uploadQueue: { id: number; target: Presigned }[] = [];
  private uploading = 0;

  protected name = signal('');
  protected car = signal('');
  protected message = signal('');
  protected website = signal('');
  protected phoneDigits = signal('');
  protected photos = signal<Photo[]>([]);
  protected photoError = signal<PhotoError | null>(null);
  protected dragging = signal(false);
  protected submitted = signal(false);
  protected status = signal<'idle' | 'sending' | 'success' | 'error'>('idle');

  protected phoneDisplay = computed(() => {
    const d = this.phoneDigits();
    return [d.slice(0, 2), d.slice(2, 5), d.slice(5, 7), d.slice(7, 9)].filter(Boolean).join(' ');
  });

  constructor() {
    inject(DestroyRef).onDestroy(() => {
      this.queue = [];
      this.pendingUpload = [];
      this.uploadQueue = [];
      if (this.presignTimer) clearTimeout(this.presignTimer);
      this.workers.forEach((w) => w.terminate());
      this.workers = [];
      this.idle = [];
      this.revokeAll();
    });
  }

  protected onPhoneInput(event: Event) {
    const input = event.target as HTMLInputElement;
    let d = input.value.replace(/\D/g, '');
    if (d.startsWith('380')) d = d.slice(3);
    else if (d.startsWith('0')) d = d.slice(1);
    d = d.slice(0, 9);
    this.phoneDigits.set(d);
    input.value = this.phoneDisplay();
  }

  protected onFilesSelected(event: Event) {
    const input = event.target as HTMLInputElement;
    this.addFiles(Array.from(input.files ?? []));
    input.value = '';
  }

  protected onDragOver(event: DragEvent) {
    event.preventDefault();
    this.dragging.set(true);
  }

  protected onDrop(event: DragEvent) {
    event.preventDefault();
    this.dragging.set(false);
    this.addFiles(Array.from(event.dataTransfer?.files ?? []));
  }

  protected removePhoto(photo: Photo) {
    this.queue = this.queue.filter((p) => p.id !== photo.id);
    this.pendingUpload = this.pendingUpload.filter((id) => id !== photo.id);
    this.uploadQueue = this.uploadQueue.filter((u) => u.id !== photo.id);
    if (photo.thumbUrl) URL.revokeObjectURL(photo.thumbUrl);
    this.photos.update((list) => list.filter((p) => p.id !== photo.id));
    this.photoError.set(null);
  }

  protected async submit(event: Event) {
    event.preventDefault();
    this.submitted.set(true);

    if (!this.name().trim() || !this.car().trim() || this.phoneDigits().length !== 9) return;
    if (this.status() === 'sending') return;

    this.status.set('sending');

    // повторяем загрузку тех фото, что упали
    const failed = this.photos().filter((p) => p.state === 'failed');
    failed.forEach((p) => this.patch(p.id, { state: 'uploading' }));
    failed.forEach((p) => this.queueForUpload(p.id));
    await this.whenIdle();

    if (this.photos().some((p) => p.state !== 'ready' || !p.key)) {
      this.status.set('error');
      return;
    }

    const body = new FormData();
    body.append('name', this.name().trim());
    body.append('phone', `+380${this.phoneDigits()}`);
    body.append('car', this.car().trim());
    if (this.message().trim()) body.append('message', this.message().trim());
    if (this.website()) body.append('website', this.website());
    this.photos().forEach((p) => body.append('photoKeys', p.key!));

    this.http.post(`${this.apiUrl}/v1/leads`, body).subscribe({
      next: () => {
        this.status.set('success');
        this.reset();
      },
      error: () => this.status.set('error'),
    });
  }

  private async whenIdle() {
    while (this.photos().some((p) => p.state === 'processing' || p.state === 'uploading')) {
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  }

  private isHeic(file: File) {
    return /\.(heic|heif)$/i.test(file.name) || /^image\/hei[cf]$/i.test(file.type);
  }

  private isImage(file: File) {
    return file.type.startsWith('image/') || this.isHeic(file);
  }

  private contentType(file: File) {
    if (this.isHeic(file)) return file.type === 'image/heif' ? 'image/heif' : 'image/heic';
    return ALLOWED_TYPES.includes(file.type) ? file.type : 'image/jpeg';
  }

  private addFiles(files: File[]) {
    this.photoError.set(null);
    const added: Photo[] = [];

    for (const file of files) {
      if (!this.isImage(file)) {
        this.photoError.set('type');
        continue;
      }
      if (file.size > MAX_SIZE) {
        this.photoError.set('size');
        continue;
      }
      if (this.photos().length + added.length >= MAX_PHOTOS) {
        this.photoError.set('count');
        break;
      }
      added.push({ id: this.nextId++, file, thumbUrl: null, state: 'processing', key: null });
    }

    if (!added.length) return;
    this.photos.update((list) => [...list, ...added]);

    if (!this.initWorkers()) {
      // воркеры недоступны, грузим оригиналы как есть
      added.forEach((p) => this.finish(p, { file: p.file, thumb: null }));
      return;
    }
    this.queue.push(...added);
    this.pump();
  }

  // ---------- сжатие в воркерах ----------

  private initWorkers(): boolean {
    if (this.workers.length) return true;
    if (!this.isBrowser || typeof Worker === 'undefined') return false;
    try {
      for (let i = 0; i < WORKERS; i++) {
        const w = new Worker(new URL('./photo.worker', import.meta.url), { type: 'module' });
        this.workers.push(w);
        this.idle.push(w);
      }
      return true;
    } catch {
      this.workers.forEach((w) => w.terminate());
      this.workers = [];
      this.idle = [];
      return false;
    }
  }

  private pump() {
    while (this.idle.length && this.queue.length) {
      const worker = this.idle.pop()!;
      const photo = this.queue.shift()!;

      const release = (result: WorkerResult) => {
        worker.onmessage = null;
        worker.onerror = null;
        this.finish(photo, result);
        this.idle.push(worker);
        this.pump();
      };

      worker.onmessage = ({ data }: MessageEvent<WorkerResult>) => release(data);
      worker.onerror = () => release({ file: photo.file, thumb: null });
      worker.postMessage({ file: photo.file });
    }
  }

  private finish(photo: Photo, result: WorkerResult) {
    // пока фото обрабатывалось, его могли удалить
    if (!this.photos().some((p) => p.id === photo.id)) return;

    const thumbUrl = result.thumb ? URL.createObjectURL(result.thumb) : null;
    this.patch(photo.id, { file: result.file, thumbUrl, state: 'uploading' });
    this.queueForUpload(photo.id);
  }

  // ---------- загрузка в R2 ----------

  private queueForUpload(id: number) {
    this.pendingUpload.push(id);
    // собираем фото, закончившие сжатие почти одновременно, в один запрос ссылок
    if (!this.presignTimer) {
      this.presignTimer = setTimeout(() => this.flushPresign(), PRESIGN_DELAY);
    }
  }

  private async flushPresign() {
    this.presignTimer = null;
    const ids = this.pendingUpload.splice(0);
    const batch = ids
      .map((id) => this.photos().find((p) => p.id === id))
      .filter((p): p is Photo => !!p);
    if (!batch.length) return;

    try {
      const targets = await firstValueFrom(
        this.http.post<Presigned[]>(`${this.apiUrl}/v1/photos/presign`, {
          contentTypes: batch.map((p) => this.contentType(p.file)),
        }),
      );
      batch.forEach((p, i) => this.uploadQueue.push({ id: p.id, target: targets[i] }));
      this.pumpUpload();
    } catch {
      batch.forEach((p) => this.patch(p.id, { state: 'failed' }));
    }
  }

  private pumpUpload() {
    while (this.uploading < UPLOAD_CONCURRENCY && this.uploadQueue.length) {
      const { id, target } = this.uploadQueue.shift()!;
      const photo = this.photos().find((p) => p.id === id);
      if (!photo) continue; // удалили, пока ждала очередь
      this.uploading++;
      this.uploadOne(photo, target).finally(() => {
        this.uploading--;
        this.pumpUpload();
      });
    }
  }

  private async uploadOne(photo: Photo, target: Presigned) {
    try {
      const res = await fetch(target.url, {
        method: 'PUT',
        body: photo.file,
        headers: { 'Content-Type': this.contentType(photo.file) },
      });
      if (!res.ok) throw new Error(String(res.status));
      this.patch(photo.id, { key: target.key, state: 'ready' });
    } catch {
      this.patch(photo.id, { state: 'failed' });
    }
  }

  private patch(id: number, changes: Partial<Photo>) {
    this.photos.update((list) => list.map((p) => (p.id === id ? { ...p, ...changes } : p)));
  }

  private revokeAll() {
    this.photos().forEach((p) => p.thumbUrl && URL.revokeObjectURL(p.thumbUrl));
  }

  private reset() {
    this.queue = [];
    this.pendingUpload = [];
    this.uploadQueue = [];
    this.revokeAll();
    this.name.set('');
    this.car.set('');
    this.message.set('');
    this.website.set('');
    this.phoneDigits.set('');
    this.photos.set([]);
    this.photoError.set(null);
    this.submitted.set(false);
  }
}
