<template>
  <div class="film-list">
    <AppHeader
      active="projects"
      :importing="importing"
      :is-admin="isAdmin"
    />
    <input ref="importFileInput" type="file" accept=".zip" style="display:none" @change="onImportFile" />

    <main class="main">
      <div class="projects-wrap" :class="{ 'showing-records': recordsOpen }">
        <div v-if="workspaceFailures.length" class="workspace-feedback">
          <span role="status">暂未加载{{ workspaceFailures.join('、') }}</span>
          <button type="button" :disabled="workspacePending.length > 0" @click="retryWorkspaceFailures">重试</button>
        </div>
        <section class="media-stage" aria-labelledby="media-stage-title">
          <div class="media-canvas" aria-hidden="true">
            <template v-if="heroVideos.length"><video v-for="video in heroVideos" :key="video.key" :ref="element => setHeroVideoElement(video.key, element)" :src="video.url" muted playsinline preload="auto" :class="{ 'hero-video-layer': true, 'is-ready': !!heroVideoReady[video.key], 'is-current': video.key === displayedHeroVideoKey, 'is-incoming': video.key === incomingHeroVideoKey }" @loadeddata="markHeroVideoReady(video, $event)" @canplay="markHeroVideoReady(video, $event)" @timeupdate="maybeAdvanceHeroVideo(video, $event)" @ended="finishHeroVideo(video)" @error="discardHeroVideo(video)"></video></template>
            <!-- 首屏数据尚未返回时，避免兜底图与视频同时下载。 -->
            <div v-else-if="!workspacePending.length" class="media-empty-motion"></div>
          </div>
          <div class="media-stage-shade"></div>
          <div class="media-stage-content">
            <h2 id="media-stage-title">项目工作台</h2>
            <template v-if="focusRecord">
              <p class="focus-current"><span>继续制作</span><b :title="focusRecord.title">{{ focusRecord.title }}</b><em>{{ focusRecord.meta }}</em></p>
            </template>
            <p v-else-if="projectListsPending" class="focus-current focus-current--empty" role="status">正在读取项目…</p>
            <p v-else-if="projectListsFailed" class="focus-current focus-current--empty">项目记录暂未加载完整。</p>
            <p v-else class="focus-current focus-current--empty">从新建短剧开始你的项目。</p>
            <div class="stage-actions">
              <el-button v-if="focusRecord" type="primary" size="large" @click="openRecord(focusRecord)"><el-icon><VideoPlay /></el-icon>继续制作</el-button>
              <el-button :type="focusRecord ? 'default' : 'primary'" size="large" @click="goNewProject"><el-icon><Plus /></el-icon>新建短剧</el-button>
            </div>
            <div class="stage-playback">
              <div class="hero-mode-switch" role="group" aria-label="主页背景来源">
                <button :class="{ active: heroMode === 'default' }" :aria-pressed="heroMode === 'default'" @click="switchHeroMode('default')">系统默认</button>
                <button :class="{ active: heroMode === 'recent' }" :aria-pressed="heroMode === 'recent'" @click="switchHeroMode('recent')">最近作品</button>
              </div>
              <div v-if="heroVideos.length > 1" class="hero-video-controls" aria-label="主页视频轮播">
                <button type="button" aria-label="上一段视频" @click="previousHeroVideo">←</button>
                <span class="hero-video-count" aria-live="polite">{{ heroVideoIndex + 1 }} / {{ heroVideos.length }}</span>
                <button type="button" aria-label="下一段视频" @click="advanceHeroVideo">→</button>
              </div>
            </div>
            <dl class="stage-data" aria-label="工作台数据">
              <div><dt>{{ workspaceCount('短剧项目', dramas.length) }}</dt><dd>短剧项目</dd></div>
              <div><dt>{{ workspaceCount('全能制作', omniProjects.length) }}</dt><dd>全能制作</dd></div>
              <div><dt>{{ workspaceCount('媒体素材', workspaceAssets.length) }}</dt><dd>媒体素材</dd></div>
            </dl>
          </div>
          <div class="project-rail" :class="{ 'is-empty': !allRecords.length }">
            <button type="button" class="records-jump" :aria-expanded="recordsOpen" aria-controls="creation-records" @click="recordsOpen = !recordsOpen">
              <span>{{ recordsOpen ? '收起记录' : '全部记录' }}</span><b>{{ allRecords.length }}</b>
            </button>
            <aside v-if="allRecords.length" class="recent-stack" aria-label="最近项目">
              <p>最近项目</p>
              <button v-for="record in allRecords.slice(0, 3)" :key="`${record.type}-${record.id}`" type="button" @click="openRecord(record)">
                <span class="recent-thumb"><img v-if="recordCover(record)" :src="recordCover(record)" alt="" /><video v-else-if="recordVideo(record)" :src="recordVideo(record)" muted playsinline preload="metadata" /><i v-else>{{ recordBadge(record) }}</i></span><div><small>{{ recordKindLabel(record) }}</small><b>{{ record.title }}</b><em>{{ record.meta }}</em></div><i>→</i>
              </button>
            </aside>
          </div>
          <aside v-if="recordsOpen" id="creation-records" class="records-panel" aria-labelledby="records-title">
            <header class="records-heading">
              <div><p>创作记录</p><h2 id="records-title">全部创作</h2></div>
              <label class="record-search">
                <el-icon aria-hidden="true"><Search /></el-icon>
                <input v-model.trim="recordQuery" type="search" aria-label="搜索项目名称或描述" placeholder="搜索项目名称或描述" />
              </label>
              <button type="button" class="records-close" aria-label="关闭创作记录" @click="recordsOpen = false">×</button>
            </header>
            <div class="filter-groups">
              <div class="record-filters" role="group" aria-label="项目关系筛选"><button v-for="scope in [{value:'all',label:'全部'},{value:'owned',label:'我创建的'},{value:'joined',label:'我参与的'}]" :key="scope.value" type="button" :class="{active: membershipFilter === scope.value}" :aria-pressed="membershipFilter === scope.value" @click="membershipFilter = scope.value">{{ scope.label }}</button></div>
              <div class="record-filters" role="group" aria-label="记录类型筛选">
                <button v-for="filter in recordFilters" :key="filter.value" type="button" :class="{ active: recordFilter === filter.value }" :aria-pressed="recordFilter === filter.value" @click="recordFilter = filter.value">{{ filter.label }}</button>
              </div>
            </div>
            <div v-if="filteredRecords.length" class="record-list">
              <article v-for="(record, index) in filteredRecords" :key="`${record.type}-${record.id}`" class="record-row">
                <button type="button" class="record-open" @click="openRecord(record)">
                  <span class="record-index">{{ String(index + 1).padStart(2, '0') }}</span>
                  <span class="record-thumb" :class="{ 'has-image': recordCover(record) || recordVideo(record) }"><img v-if="recordCover(record)" :src="recordCover(record)" alt="" loading="lazy" decoding="async" /><video v-else-if="recordVideo(record)" :src="recordVideo(record)" muted playsinline preload="metadata" /><i v-else>{{ recordBadge(record) }}</i></span>
                  <span class="record-title"><small>{{ record.label }}{{ record.type === 'drama' ? ' · ' + ({owner:'负责人',editor:'编辑成员',viewer:'只读成员'}[record.source.permissions?.role] || '负责人') : '' }}</small><b :title="record.title">{{ record.title }}</b><em>{{ record.description }}</em></span>
                  <span class="record-meta">{{ record.meta }}</span><span class="record-arrow">→</span>
                </button>
                <div class="record-actions record-actions--panel">
                  <el-button v-if="record.type !== 'drama' || record.source.permissions?.can_manage !== false" circle type="danger" plain :icon="Delete" :title="`删除${record.title}`" :aria-label="`删除${record.title}`" @click.stop="deleteRecord(record)" />
                </div>
              </article>
            </div>
            <div v-else-if="projectListsPending" class="record-no-result" role="status">正在读取项目…</div>
            <div v-else-if="projectListsFailed" class="record-no-result">项目记录暂未加载完整。</div>
            <div v-else-if="recordFilter === 'board' && !recordQuery && !creativeBoards.length" class="record-no-result"><b>还没有画布</b><span>新建一张纯画布，从素材出发自由生成视频。</span><el-button type="primary" @click="createBoard">新建画布</el-button></div>
            <div v-else class="record-no-result"><b>没有匹配的创作记录</b><span>换一个关键词或筛选类型。</span></div>
          </aside>
        </section>

        <section v-if="!recordsOpen && heroMedia.length" class="media-showcase" aria-labelledby="media-showcase-title">
          <header class="section-heading"><div><h2 id="media-showcase-title">镜头素材</h2></div><button type="button" @click="$router.push('/media-library')">查看全部素材 →</button></header>
          <div class="media-filmstrip">
            <button v-for="(asset, index) in heroMedia" :key="asset.id" type="button" :class="`film-frame film-frame--${index + 1}`" @click="$router.push('/media-library')">
              <img :src="assetCoverUrl(asset)" :alt="asset.name || '创作媒体'" loading="lazy" decoding="async" />
              <span><small>{{ asset.type === 'video' ? '视频' : '画面' }} · {{ String(index + 1).padStart(2, '0') }}</small><b>{{ asset.name || '未命名镜头' }}</b></span>
            </button>
          </div>
        </section>

      </div>
    </main>

    <footer class="site-footer" aria-label="网站备案信息">
      <SiteIcpLink />
    </footer>

    <!-- 新建项目：先填标题和描述 -->
    <el-dialog
      v-model="showNewDialog"
      title="新建项目"
      class="new-project-dialog"
      width="min(500px, calc(100vw - 32px))"
      :close-on-click-modal="false"
      @closed="resetNewForm"
    >
      <el-form :model="newForm" label-width="80px" label-position="top">
        <el-form-item label="标题" required>
          <el-input v-model="newForm.title" maxlength="100" show-word-limit />
        </el-form-item>
        <el-form-item label="描述">
          <el-input v-model="newForm.description" type="textarea" :rows="3" placeholder="选填" />
        </el-form-item>
        <el-form-item label="画面比例">
          <el-select v-model="newForm.aspect_ratio" style="width: 100%">
            <el-option label="16:9 横屏（默认）" value="16:9" />
            <el-option label="9:16 竖屏（短视频）" value="9:16" />
            <el-option label="3:4 竖版" value="3:4" />
            <el-option label="1:1 方形" value="1:1" />
            <el-option label="4:3 传统横屏" value="4:3" />
            <el-option label="21:9 宽银幕" value="21:9" />
          </el-select>
          <p class="ratio-hint">影响分镜图和视频的生成比例，短视频选 9:16</p>
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="showNewDialog = false">取消</el-button>
        <el-button type="primary" :loading="newSaving" :disabled="!newForm.title?.trim()" @click="submitNew">确定</el-button>
      </template>
    </el-dialog>

    <!-- AI 配置弹窗 -->
    <el-dialog v-if="isAdmin" v-model="showAiConfigDialog" title="AI 配置" width="90%" destroy-on-close>
      <AIConfigContent v-if="showAiConfigDialog" />
    </el-dialog>

    <!-- 公共角色库 -->
    <el-dialog v-model="showCharLibrary" title="素材库 · 角色" width="720px" destroy-on-close class="library-dialog" @open="loadCharLibraryList">
      <div class="library-toolbar">
        <el-input v-model="charLibraryKeyword" placeholder="搜索名称或描述" clearable style="width: 200px" @input="debouncedLoadCharLibrary()" />
      </div>
      <div v-loading="charLibraryLoading" class="library-list">
        <div v-for="item in charLibraryList" :key="item.id" class="library-item">
          <div class="library-item-cover" @click="openImagePreview(assetImageUrl(item))">
            <img v-if="item.image_url || item.local_path" :src="assetImageUrl(item)" alt="" />
            <span v-else class="library-item-placeholder">暂无图</span>
          </div>
          <div class="library-item-info">
            <div class="library-item-name">{{ item.name || '未命名' }}</div>
            <div class="library-item-desc">{{ (item.description || '').slice(0, 60) }}{{ (item.description || '').length > 60 ? '…' : '' }}</div>
            <div class="library-item-actions">
              <el-button size="small" @click="openEditCharLibrary(item)">编辑</el-button>
              <el-button size="small" type="danger" plain @click="onDeleteCharLibrary(item)">删除</el-button>
            </div>
          </div>
        </div>
        <div v-if="!charLibraryLoading && charLibraryList.length === 0" class="library-empty">暂无角色。可在项目中将角色「加入素材库」。</div>
      </div>
      <div class="library-pagination">
        <el-pagination v-model:current-page="charLibraryPage" v-model:page-size="charLibraryPageSize" :total="charLibraryTotal" :page-sizes="[10, 20, 50]" layout="total, sizes, prev, pager, next" @current-change="loadCharLibraryList" @size-change="loadCharLibraryList" />
      </div>
      <template #footer><el-button @click="showCharLibrary = false">关闭</el-button></template>
    </el-dialog>
    <!-- 编辑公共角色 -->
    <el-dialog v-model="showEditCharLibrary" title="编辑素材角色" width="480px" @close="editCharLibraryForm = null">
      <el-form v-if="editCharLibraryForm" label-width="80px">
        <el-form-item label="图片">
          <div class="lib-img-editor">
            <div class="lib-img-thumb" @click="openImagePreview(assetImageUrl(editCharLibraryForm))">
              <img v-if="editCharLibraryForm.image_url || editCharLibraryForm.local_path" :src="assetImageUrl(editCharLibraryForm)" />
              <div v-else class="lib-img-empty"><el-icon><PictureFilled /></el-icon></div>
            </div>
            <div class="lib-img-btns">
              <el-button size="small" :loading="editCharLibraryForm.imgUploading" @click="charLibFileRef.click()">上传图片</el-button>
              <el-button size="small" type="primary" :loading="editCharLibraryForm.imgGenerating" @click="doGenerateLibImg(editCharLibraryForm, (editCharLibraryForm.name + (editCharLibraryForm.description ? ', ' + editCharLibraryForm.description : '')), characterLibraryAPI, loadCharLibraryList)">AI 生成</el-button>
            </div>
          </div>
          <input ref="charLibFileRef" type="file" accept="image/*" style="display:none" @change="e => doUploadLibImg(e, editCharLibraryForm, characterLibraryAPI, loadCharLibraryList)" />
        </el-form-item>
        <el-form-item label="名称"><el-input v-model="editCharLibraryForm.name" placeholder="角色名称" /></el-form-item>
        <el-form-item label="分类"><el-input v-model="editCharLibraryForm.category" placeholder="可选" /></el-form-item>
        <el-form-item label="描述"><el-input v-model="editCharLibraryForm.description" type="textarea" :rows="3" placeholder="可选" /></el-form-item>
        <el-form-item label="标签"><el-input v-model="editCharLibraryForm.tags" placeholder="可选，逗号分隔" /></el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="showEditCharLibrary = false">取消</el-button>
        <el-button type="primary" :loading="editCharLibrarySaving" @click="submitEditCharLibrary">保存</el-button>
      </template>
    </el-dialog>

    <!-- 公共场景库 -->
    <el-dialog v-model="showSceneLibrary" title="素材库 · 场景" width="720px" destroy-on-close class="library-dialog" @open="loadSceneLibraryList">
      <div class="library-toolbar">
        <el-input v-model="sceneLibraryKeyword" placeholder="搜索地点或描述" clearable style="width: 200px" @input="debouncedLoadSceneLibrary()" />
      </div>
      <div v-loading="sceneLibraryLoading" class="library-list">
        <div v-for="item in sceneLibraryList" :key="item.id" class="library-item">
          <div class="library-item-cover" @click="openImagePreview(assetImageUrl(item))">
            <img v-if="item.image_url || item.local_path" :src="assetImageUrl(item)" alt="" />
            <span v-else class="library-item-placeholder">暂无图</span>
          </div>
          <div class="library-item-info">
            <div class="library-item-name">{{ item.location || item.time || '未命名' }}</div>
            <div class="library-item-desc">{{ (item.description || item.prompt || '').slice(0, 60) }}{{ (item.description || item.prompt || '').length > 60 ? '…' : '' }}</div>
            <div class="library-item-actions">
              <el-button size="small" @click="openEditSceneLibrary(item)">编辑</el-button>
              <el-button size="small" type="danger" plain @click="onDeleteSceneLibrary(item)">删除</el-button>
            </div>
          </div>
        </div>
        <div v-if="!sceneLibraryLoading && sceneLibraryList.length === 0" class="library-empty">暂无场景。可在项目中将场景「加入素材库」。</div>
      </div>
      <div class="library-pagination">
        <el-pagination v-model:current-page="sceneLibraryPage" v-model:page-size="sceneLibraryPageSize" :total="sceneLibraryTotal" :page-sizes="[10, 20, 50]" layout="total, sizes, prev, pager, next" @current-change="loadSceneLibraryList" @size-change="loadSceneLibraryList" />
      </div>
      <template #footer><el-button @click="showSceneLibrary = false">关闭</el-button></template>
    </el-dialog>
    <!-- 编辑公共场景 -->
    <el-dialog v-model="showEditSceneLibrary" title="编辑素材场景" width="480px" @close="editSceneLibraryForm = null">
      <el-form v-if="editSceneLibraryForm" label-width="80px">
        <el-form-item label="图片">
          <div class="lib-img-editor">
            <div class="lib-img-thumb" @click="openImagePreview(assetImageUrl(editSceneLibraryForm))">
              <img v-if="editSceneLibraryForm.image_url || editSceneLibraryForm.local_path" :src="assetImageUrl(editSceneLibraryForm)" />
              <div v-else class="lib-img-empty"><el-icon><PictureFilled /></el-icon></div>
            </div>
            <div class="lib-img-btns">
              <el-button size="small" :loading="editSceneLibraryForm.imgUploading" @click="sceneLibFileRef.click()">上传图片</el-button>
              <el-button size="small" type="primary" :loading="editSceneLibraryForm.imgGenerating" @click="doGenerateLibImg(editSceneLibraryForm, ([editSceneLibraryForm.location, editSceneLibraryForm.time, editSceneLibraryForm.description].filter(Boolean).join(', ')), sceneLibraryAPI, loadSceneLibraryList)">AI 生成</el-button>
            </div>
          </div>
          <input ref="sceneLibFileRef" type="file" accept="image/*" style="display:none" @change="e => doUploadLibImg(e, editSceneLibraryForm, sceneLibraryAPI, loadSceneLibraryList)" />
        </el-form-item>
        <el-form-item label="地点"><el-input v-model="editSceneLibraryForm.location" placeholder="场景地点" /></el-form-item>
        <el-form-item label="时间"><el-input v-model="editSceneLibraryForm.time" placeholder="如：浅色/夜晚" /></el-form-item>
        <el-form-item label="分类"><el-input v-model="editSceneLibraryForm.category" placeholder="可选" /></el-form-item>
        <el-form-item label="描述"><el-input v-model="editSceneLibraryForm.description" type="textarea" :rows="3" placeholder="可选" /></el-form-item>
        <el-form-item label="标签"><el-input v-model="editSceneLibraryForm.tags" placeholder="可选，逗号分隔" /></el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="showEditSceneLibrary = false">取消</el-button>
        <el-button type="primary" :loading="editSceneLibrarySaving" @click="submitEditSceneLibrary">保存</el-button>
      </template>
    </el-dialog>

    <!-- 公共道具库 -->
    <el-dialog v-model="showPropLibrary" title="素材库 · 道具" width="720px" destroy-on-close class="library-dialog" @open="loadPropLibraryList">
      <div class="library-toolbar">
        <el-input v-model="propLibraryKeyword" placeholder="搜索名称或描述" clearable style="width: 200px" @input="debouncedLoadPropLibrary()" />
      </div>
      <div v-loading="propLibraryLoading" class="library-list">
        <div v-for="item in propLibraryList" :key="item.id" class="library-item">
          <div class="library-item-cover" @click="openImagePreview(assetImageUrl(item))">
            <img v-if="item.image_url || item.local_path" :src="assetImageUrl(item)" alt="" />
            <span v-else class="library-item-placeholder">暂无图</span>
          </div>
          <div class="library-item-info">
            <div class="library-item-name">{{ item.name || '未命名' }}</div>
            <div class="library-item-desc">{{ (item.description || item.prompt || '').slice(0, 60) }}{{ (item.description || item.prompt || '').length > 60 ? '…' : '' }}</div>
            <div class="library-item-actions">
              <el-button size="small" @click="openEditPropLibrary(item)">编辑</el-button>
              <el-button size="small" type="danger" plain @click="onDeletePropLibrary(item)">删除</el-button>
            </div>
          </div>
        </div>
        <div v-if="!propLibraryLoading && propLibraryList.length === 0" class="library-empty">暂无道具。可在项目中将道具「加入素材库」。</div>
      </div>
      <div class="library-pagination">
        <el-pagination v-model:current-page="propLibraryPage" v-model:page-size="propLibraryPageSize" :total="propLibraryTotal" :page-sizes="[10, 20, 50]" layout="total, sizes, prev, pager, next" @current-change="loadPropLibraryList" @size-change="loadPropLibraryList" />
      </div>
      <template #footer><el-button @click="showPropLibrary = false">关闭</el-button></template>
    </el-dialog>
    <!-- 编辑公共道具 -->
    <el-dialog v-model="showEditPropLibrary" title="编辑素材道具" width="480px" @close="editPropLibraryForm = null">
      <el-form v-if="editPropLibraryForm" label-width="80px">
        <el-form-item label="图片">
          <div class="lib-img-editor">
            <div class="lib-img-thumb" @click="openImagePreview(assetImageUrl(editPropLibraryForm))">
              <img v-if="editPropLibraryForm.image_url || editPropLibraryForm.local_path" :src="assetImageUrl(editPropLibraryForm)" />
              <div v-else class="lib-img-empty"><el-icon><PictureFilled /></el-icon></div>
            </div>
            <div class="lib-img-btns">
              <el-button size="small" :loading="editPropLibraryForm.imgUploading" @click="propLibFileRef.click()">上传图片</el-button>
              <el-button size="small" type="primary" :loading="editPropLibraryForm.imgGenerating" @click="doGenerateLibImg(editPropLibraryForm, (editPropLibraryForm.name + (editPropLibraryForm.description ? ', ' + editPropLibraryForm.description : '')), propLibraryAPI, loadPropLibraryList)">AI 生成</el-button>
            </div>
          </div>
          <input ref="propLibFileRef" type="file" accept="image/*" style="display:none" @change="e => doUploadLibImg(e, editPropLibraryForm, propLibraryAPI, loadPropLibraryList)" />
        </el-form-item>
        <el-form-item label="名称"><el-input v-model="editPropLibraryForm.name" placeholder="道具名称" /></el-form-item>
        <el-form-item label="分类"><el-input v-model="editPropLibraryForm.category" placeholder="可选" /></el-form-item>
        <el-form-item label="描述"><el-input v-model="editPropLibraryForm.description" type="textarea" :rows="3" placeholder="可选" /></el-form-item>
        <el-form-item label="标签"><el-input v-model="editPropLibraryForm.tags" placeholder="可选，逗号分隔" /></el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="showEditPropLibrary = false">取消</el-button>
        <el-button type="primary" :loading="editPropLibrarySaving" @click="submitEditPropLibrary">保存</el-button>
      </template>
    </el-dialog>

    <!-- 图片放大预览 -->
    <Teleport to="body">
      <div v-if="previewImageUrl" class="image-preview-overlay" @click="previewImageUrl = null">
        <img :src="previewImageUrl" alt="" class="image-preview-img" @click.stop="previewImageUrl = null" />
      </div>
    </Teleport>

    <!-- 编辑项目：修改标题和故事 -->

  </div>
</template>

<script setup>
import { computed, ref, nextTick, onBeforeUnmount, onMounted, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { ElMessage, ElMessageBox } from 'element-plus'
import { Delete, PictureFilled, Plus, Search, VideoPlay } from '@element-plus/icons-vue'
import AppHeader from '@/components/ui/AppHeader.vue'
import SiteIcpLink from '@/components/SiteIcpLink.vue'
import { dramaAPI } from '@/api/drama'
import { loadAllProjects } from '@/utils/projectList'
import { characterLibraryAPI } from '@/api/characterLibrary'
import { sceneLibraryAPI } from '@/api/sceneLibrary'
import { propLibraryAPI } from '@/api/propLibrary'
import AIConfigContent from '@/components/LazyAIConfig'
import { uploadAPI } from '@/api/upload'
import { imagesAPI } from '@/api/images'
import { taskAPI } from '@/api/task'
import { monitorTask } from '@/utils/taskMonitor'
import { omniVideoAPI } from '@/api/omniVideo'
import { videosAPI } from '@/api/videos'
import { creativeBoardAPI } from '@/api/creativeBoards'
import { readAuthUser } from '@/utils/authUser'
import { formatChinaDate } from '@/utils/time'
import { promptCreateCreativeBoard, startOmniProject } from '@/utils/workspaceEntry'

const router = useRouter()
const route = useRoute()

// 共享标签栏只负责跳转：需要首页上下文的操作以查询参数落到这里再执行，
// 这样同一个标签栏在任何页面渲染都能得到一致结果。
function applyRouteIntent() {
  const query = route.query
  if (query.new === '1') showNewDialog.value = true
  else if (query.import === '1') triggerImport()
  else if (query.deleted === '1') manageDeletedOmniProjects()
  else if (query.config === '1') {
    if (!isAdmin) return
    showAiConfigDialog.value = true
  }
  else if (query.assets === 'characters') showCharLibrary.value = true
  else if (query.assets === 'scenes') showSceneLibrary.value = true
  else if (query.assets === 'props') showPropLibrary.value = true
  else return
  router.replace({ path: '/' })
}

function createBoard() {
  return promptCreateCreativeBoard(router)
}

// 库编辑图片 – 文件输入 refs
const charLibFileRef  = ref(null)
const sceneLibFileRef = ref(null)
const propLibFileRef  = ref(null)

// 共享：上传图片
async function doUploadLibImg(event, form, api, reloadFn) {
  const file = event.target?.files?.[0]
  if (event.target) event.target.value = ''
  if (!file || !form?.id) return
  form.imgUploading = true
  try {
    const res = await uploadAPI.uploadImage(file)
    const data = res?.data ?? res
    const url = data?.url || data?.path || data?.local_path
    if (!url) { ElMessage.error('上传未返回地址'); return }
    form.image_url = url
    form.local_path = data?.local_path ?? null
    await api.update(form.id, { image_url: url, local_path: null })
    reloadFn()
    ElMessage.success('图片已更新')
  } catch (e) { ElMessage.error(e.message || '上传失败') }
  finally { form.imgUploading = false }
}

// 共享：AI 生成图片
const imageQueries = new AbortController()
async function doGenerateLibImg(form, prompt, api, reloadFn) {
  if (form.imgGenerating) return
  if (!prompt?.trim()) { ElMessage.warning('请先填写名称或描述'); return }
  form.imgGenerating = true
  try {
    const res = await imagesAPI.create({ prompt: prompt.trim(), drama_id: null })
    const imgData = res?.data ?? res
    const taskId = imgData?.task_id
    if (!taskId) throw new Error('未返回任务ID')
    const task = await monitorTask(taskId, taskAPI.get, { maxAttempts: 300, interval: 1500, signal: imageQueries.signal })
    if (task.status === 'stopped') return
    if (task.status !== 'completed') throw new Error(task.error)
    const result = task.result
    const imageUrl = result?.image_url
    const localPath = result?.local_path ?? null
    if (!imageUrl && !localPath) throw new Error('未获取到图片地址')
    form.image_url = imageUrl || ''
    form.local_path = localPath
    await api.update(form.id, { image_url: imageUrl || null, local_path: localPath })
    reloadFn()
    ElMessage.success('AI 图片已生成')
  } catch (e) { ElMessage.error(e.message || '生成失败') }
  finally { form.imgGenerating = false }
}

const WORKSPACE_LOAD_TIMEOUT_MS = 10000
const projectLists = ['短剧项目', '全能制作', '纯画布']
const workspacePending = ref([...projectLists])
const workspaceFailures = ref([])
const projectListsPending = computed(() => projectLists.some(label => workspacePending.value.includes(label)))
const projectListsFailed = computed(() => projectLists.some(label => workspaceFailures.value.includes(label)))
let cancelWorkspaceLoad
function workspaceCount(label, count) {
  if (count || (!workspacePending.value.includes(label) && !workspaceFailures.value.includes(label))) return count
  return '—'
}
const dramas = ref([])
const omniProjects = ref([])
const creativeBoards = ref([])
const workspaceAssets = ref([])
const workspaceVideos = ref([])
const defaultHeroVideos = ref([])
const recordQuery = ref('')
const recordFilter = ref('all')
const membershipFilter = ref('all')
const recordsOpen = ref(false)
const heroVideoFailed = ref(false)
const heroVideoIndex = ref(0)
/** 主页背景展示模式：default=系统默认兜底；recent=自己的最近作品。默认兜底，切换才显示最近。 */
const heroMode = ref('default')
const heroVideoReady = ref({})
const displayedHeroVideoKey = ref('')
const incomingHeroVideoKey = ref('')
const heroVideoElements = new Map()
let heroRotationTimer = null
let heroVideoRevealTimer = null
let heroVideoTransitionTimer = null
let heroVideoSwapSequence = 0
let heroVideoActivatingKey = ''
let heroVideoAdvanceKey = ''

function assetCoverUrl(asset) {
  if (!asset) return ''
  if (asset.thumbnail_local_path) return `/static/${String(asset.thumbnail_local_path).replace(/^\/+/, '')}`
  if (asset.local_path && asset.type === 'image') return `/static/${String(asset.local_path).replace(/^\/+/, '')}`
  return asset.type === 'image' ? (asset.url || '') : ''
}

function assetMediaUrl(asset) {
  if (!asset) return ''
  const localPath = asset.local_path || asset.video_local_path || asset.image_local_path
  if (localPath) return `/static/${String(localPath).replace(/^\/+/, '')}`
  return asset.url || asset.video_url || asset.image_url || ''
}

const heroMedia = computed(() => workspaceAssets.value.filter(asset => assetCoverUrl(asset)).slice(0, 10))
const heroVideos = computed(() => {
  const recentSeen = new Set()
  const recentVideos = [...workspaceVideos.value]
    .filter(video => video.status === 'completed' && assetMediaUrl(video))
    .map(video => ({ key: `video-${video.id}-${assetMediaUrl(video)}`, url: assetMediaUrl(video), projectId: video.drama_id || null }))
    .filter(video => {
      if (recentSeen.has(video.url)) return false
      recentSeen.add(video.url)
      return true
    })
    // 主页只保留最近四条，控制预加载数量；同一项目的多个成片也属于可轮播作品。
    .slice(0, 4)
  // 默认展示系统默认兜底资源；仅当用户手动切换到「最近作品」模式才展示自己的成片。
  const defaultSeen = new Set()
  const defaults = defaultHeroVideos.value
    .filter(video => video.status === 'completed' && (video.oss_url || assetMediaUrl(video)))
    // 同源 /static 响应有明确的浏览器缓存策略。仅在没有持久化路径时使用 CDN 地址。
    .map(video => ({ key: `default-video-${video.id}-${(assetMediaUrl(video) || video.oss_url)}`, url: assetMediaUrl(video) || video.oss_url, projectId: null }))
    .filter(video => {
      if (defaultSeen.has(video.url)) return false
      defaultSeen.add(video.url)
      return true
    })
    .slice(0, 3)
  return heroMode.value === 'recent' ? (recentVideos.length ? recentVideos : defaults) : (defaults.length ? defaults : recentVideos)
})
const activeHeroVideo = computed(() => heroVideos.value[heroVideoIndex.value] || null)
function setHeroVideoElement(key, element) {
  if (element) heroVideoElements.set(key, element)
  else heroVideoElements.delete(key)
}
function pauseInactiveHeroVideos(activeKey) {
  heroVideoElements.forEach((element, key) => { if (key !== activeKey) element.pause?.() })
}
function revealHeroVideo(video, element) {
  if (!video?.key || activeHeroVideo.value?.key !== video.key || heroVideoActivatingKey === video.key) return
  heroVideoActivatingKey = video.key
  heroVideoAdvanceKey = ''
  const sequence = ++heroVideoSwapSequence
  window.clearTimeout(heroVideoRevealTimer)
  if (element.ended || element.currentTime > 0.12) {
    try { element.currentTime = 0 } catch (_) {}
  }
  const reveal = () => {
    if (sequence !== heroVideoSwapSequence || activeHeroVideo.value?.key !== video.key) return
    window.clearTimeout(heroVideoRevealTimer)
    if (!displayedHeroVideoKey.value || displayedHeroVideoKey.value === video.key) {
      incomingHeroVideoKey.value = ''
      displayedHeroVideoKey.value = video.key
      heroVideoActivatingKey = ''
      pauseInactiveHeroVideos(video.key)
      return
    }
    // 旧视频保持全亮。新视频在上层完成淡入后，才替换当前视频。
    incomingHeroVideoKey.value = video.key
    window.clearTimeout(heroVideoTransitionTimer)
    heroVideoTransitionTimer = window.setTimeout(() => {
      if (sequence !== heroVideoSwapSequence || activeHeroVideo.value?.key !== video.key) return
      displayedHeroVideoKey.value = video.key
      incomingHeroVideoKey.value = ''
      heroVideoActivatingKey = ''
      pauseInactiveHeroVideos(video.key)
    }, 160)
  }
  element.play?.().catch(() => {})
  if (typeof element.requestVideoFrameCallback === 'function') element.requestVideoFrameCallback(reveal)
  heroVideoRevealTimer = window.setTimeout(reveal, 500)
}
function markHeroVideoReady(video, event) {
  if (!video?.key) return
  if (!heroVideoReady.value[video.key]) heroVideoReady.value = { ...heroVideoReady.value, [video.key]: true }
  if (activeHeroVideo.value?.key === video.key) revealHeroVideo(video, event.currentTarget)
}
function discardHeroVideo(video) {
  if (!video?.key) return
  heroVideoReady.value = { ...heroVideoReady.value, [video.key]: false }
  if (activeHeroVideo.value?.key === video.key) handleHeroVideoError()
}
function maybeAdvanceHeroVideo(video, event) {
  if (video?.key !== displayedHeroVideoKey.value || video.key !== activeHeroVideo.value?.key || heroVideoAdvanceKey === video.key) return
  const element = event.currentTarget
  if (Number.isFinite(element.duration) && element.duration > 0.5 && element.duration - element.currentTime <= 0.2) {
    heroVideoAdvanceKey = video.key
    advanceHeroVideo()
  }
}
function finishHeroVideo(video) {
  if (video?.key !== activeHeroVideo.value?.key || heroVideoAdvanceKey === video.key) return
  heroVideoAdvanceKey = video.key
  advanceHeroVideo()
}
watch(activeHeroVideo, async (video) => {
  heroVideoAdvanceKey = ''
  heroVideoActivatingKey = ''
  ++heroVideoSwapSequence
  window.clearTimeout(heroVideoRevealTimer)
  window.clearTimeout(heroVideoTransitionTimer)
  incomingHeroVideoKey.value = ''
  if (!video?.key) {
    displayedHeroVideoKey.value = ''
    pauseInactiveHeroVideos('')
    return
  }
  await nextTick()
  const element = heroVideoElements.get(video.key)
  if (element && element.readyState >= 3) {
    heroVideoReady.value = { ...heroVideoReady.value, [video.key]: true }
    revealHeroVideo(video, element)
  }
}, { immediate: true })

function stopHeroRotation() {
  if (heroRotationTimer) window.clearTimeout(heroRotationTimer)
  heroRotationTimer = null
}
function scheduleHeroRotation() {
  stopHeroRotation()
  if (heroVideos.value.length > 1) heroRotationTimer = window.setTimeout(advanceHeroVideo, 9000)
}
function switchHeroMode(mode) { if (heroMode.value === mode) return; heroMode.value = mode; heroVideoIndex.value = 0 }
function selectHeroVideo(index) {
  if (!heroVideos.value.length) return
  heroVideoIndex.value = (index + heroVideos.value.length) % heroVideos.value.length
  heroVideoFailed.value = false
  scheduleHeroRotation()
}
function advanceHeroVideo() { selectHeroVideo(heroVideoIndex.value + 1) }
function previousHeroVideo() { selectHeroVideo(heroVideoIndex.value - 1) }
function handleHeroVideoError() {
  heroVideoFailed.value = true
  if (heroVideos.value.length > 1) window.setTimeout(advanceHeroVideo, 400)
}
let lastSeenHeroSignature = ''
watch(heroVideos, (videos) => {
  if (!videos.length) { stopHeroRotation(); heroVideoIndex.value = 0; lastSeenHeroSignature = ''; return }
  if (heroVideoIndex.value >= videos.length) heroVideoIndex.value = 0
  heroVideoFailed.value = false
  // 无关的数据刷新（增删项目等）会整体替换数组；素材集合没变时保持既有
  // 轮播节奏，避免当前视频层被无谓地重建与重新拉流。
  const signature = videos.map((item) => item.key).join('|')
  if (signature === lastSeenHeroSignature) return
  lastSeenHeroSignature = signature
  scheduleHeroRotation()
}, { flush: 'post' })
const allRecords = computed(() => {
  const dramaRecords = dramas.value.map(drama => ({
    id: drama.id,
    type: 'drama',
    video_url: latestDramaVideo(drama.id),
    label: `短剧项目 · ${formatStatus(drama.status)}`,
    title: drama.title || '未命名项目',
    description: drama.description || '暂无故事描述',
    meta: `${drama.episode_count ?? drama.episodes?.length ?? 0} 集 · ${drama.storyboard_count ?? totalStoryboards(drama)} 分镜`,
    updatedAt: drama.updated_at,
    source: drama,
  }))
  const omniRecords = omniProjects.value.map(project => ({
    id: project.id,
    type: 'omni',
    label: '全能视频 · 连续镜头',
    title: project.name || '未命名全能项目',
    description: project.description || '全能视频制作序列',
    meta: `${project.completed_count || 0} / ${project.shot_count || 0} 镜头完成`,
    updatedAt: project.updated_at,
    video_url: project.latest_video_url || null,
    source: project,
  }))
  const boardRecords = creativeBoards.value.map(board => ({
    id: board.id,
    type: 'board',
    label: '纯画布',
    title: board.name || '未命名画布',
    description: '从素材出发，自由生成和挑选视频',
    meta: `更新于 ${formatChinaDate(board.updated_at)}`,
    updatedAt: board.updated_at,
    source: board,
  }))
  return [...dramaRecords, ...omniRecords, ...boardRecords].sort((a, b) => new Date(b.updatedAt || 0) - new Date(a.updatedAt || 0))
})
const focusRecord = computed(() => allRecords.value.find(record => record.type === 'drama') || allRecords.value[0] || null)
const recordFilters = computed(() => [
  { value: 'all', label: '全部记录', count: allRecords.value.length },
  { value: 'drama', label: '短剧项目', count: dramas.value.length },
  { value: 'omni', label: '全能制作', count: omniProjects.value.length },
  { value: 'board', label: '纯画布', count: creativeBoards.value.length },
])
const filteredRecords = computed(() => {
  const keyword = recordQuery.value.toLowerCase()
  return allRecords.value.filter(record => {
    if (membershipFilter.value === 'owned' && record.type === 'drama' && record.source.permissions?.role !== 'owner') return false
    if (membershipFilter.value === 'joined' && (record.type !== 'drama' || !['editor', 'viewer'].includes(record.source.permissions?.role))) return false
    if (recordFilter.value !== 'all' && record.type !== recordFilter.value) return false
    return !keyword || `${record.title} ${record.description} ${record.label}`.toLowerCase().includes(keyword)
  })
})

function openRecord(record) {
  if (record?.type === 'omni') openOmniProject(record.id)
  else if (record?.type === 'board') router.push(`/creative-boards/${record.id}`)
  else if (record?.id) openProject(record.id)
}

// 创作记录里的类别标签与缩略图占位字，三类记录共用一套映射。
const RECORD_KINDS = { drama: { label: '短剧', badge: '剧' }, omni: { label: '全能视频', badge: '片' }, board: { label: '纯画布', badge: '画' } }
function recordKindLabel(record) { return RECORD_KINDS[record?.type]?.label || '项目' }
function recordBadge(record) { return RECORD_KINDS[record?.type]?.badge || '项' }

function deleteRecord(record) {
  if (record?.type === 'drama') return onDelete(record.source)
  if (record?.type === 'board') return deleteCreativeBoard(record.source)
  return deleteOmniProject(record.source)
}

async function deleteCreativeBoard(board) {
  try {
    await ElMessageBox.confirm(`删除“${board.name || '未命名画布'}”？画布会从创作记录移除，已生成的成片与素材保留，且暂不支持恢复。`, '删除纯画布', { type: 'warning' })
    await creativeBoardAPI.remove(board.id)
    ElMessage.success('画布已删除')
    loadList()
  } catch (_) {}
}

function latestDramaVideo(dramaId) {
  const latest = (workspaceVideos.value || []).filter(v => Number(v.drama_id) === Number(dramaId)).sort((a, b) => new Date(b.created_at || 0) - new Date(a.created_at || 0))[0]
  if (!latest) return null
  if (latest.video_url) return latest.video_url
  if (latest.local_path) return '/static/' + String(latest.local_path).replace(/^\/+/, '')
  return null
}
function recordVideo(record) {
  if (!record) return null
  if (record.video_url) return record.video_url
  if (record.type === 'drama') return latestDramaVideo(record.id)
  return null
}
function recordCover(record) {
  if (record?.type !== 'drama') return ''
  const matched = workspaceAssets.value.find(asset => Number(asset.drama_id) === Number(record.id) && assetCoverUrl(asset))
  return assetCoverUrl(matched)
}

const showAiConfigDialog = ref(false)

// 图片预览
const previewImageUrl = ref(null)
function assetImageUrl(item) {
  if (!item) return ''
  if (typeof item === 'string') return item.startsWith('http') ? item : item
  const localPath = item.local_path && String(item.local_path).trim()
  if (localPath) return '/static/' + localPath.replace(/^\//, '')
  return item.image_url || ''
}
function openImagePreview(url) {
  if (url) previewImageUrl.value = url
}

// 公共角色库
const showCharLibrary = ref(false)
const charLibraryList = ref([])
const charLibraryLoading = ref(false)
const charLibraryPage = ref(1)
const charLibraryPageSize = ref(20)
const charLibraryTotal = ref(0)
const charLibraryKeyword = ref('')
const showEditCharLibrary = ref(false)
const editCharLibraryForm = ref(null)
const editCharLibrarySaving = ref(false)
let charLibraryKeywordTimer = null

async function loadCharLibraryList() {
  charLibraryLoading.value = true
  try {
    const res = await characterLibraryAPI.list({ page: charLibraryPage.value, page_size: charLibraryPageSize.value, keyword: charLibraryKeyword.value || undefined, global: 1 })
    charLibraryList.value = res?.items ?? []
    const p = res?.pagination ?? {}
    charLibraryTotal.value = p.total ?? 0
    if (p.page != null) charLibraryPage.value = p.page
    if (p.page_size != null) charLibraryPageSize.value = p.page_size
  } catch { charLibraryList.value = [] } finally { charLibraryLoading.value = false }
}
function debouncedLoadCharLibrary() {
  if (charLibraryKeywordTimer) clearTimeout(charLibraryKeywordTimer)
  charLibraryKeywordTimer = setTimeout(() => { charLibraryPage.value = 1; loadCharLibraryList() }, 300)
}
function openEditCharLibrary(item) {
  editCharLibraryForm.value = { id: item.id, name: item.name ?? '', category: item.category ?? '', description: item.description ?? '', tags: item.tags ?? '', image_url: item.image_url ?? '', local_path: item.local_path ?? null, imgUploading: false, imgGenerating: false }
  showEditCharLibrary.value = true
}
async function submitEditCharLibrary() {
  if (!editCharLibraryForm.value?.id) return
  editCharLibrarySaving.value = true
  try {
    await characterLibraryAPI.update(editCharLibraryForm.value.id, { name: editCharLibraryForm.value.name, category: editCharLibraryForm.value.category || null, description: editCharLibraryForm.value.description || null, tags: editCharLibraryForm.value.tags || null, image_url: editCharLibraryForm.value.image_url || null, local_path: editCharLibraryForm.value.local_path ?? null })
    ElMessage.success('已保存')
    showEditCharLibrary.value = false
    loadCharLibraryList()
  } catch (e) { ElMessage.error(e.message || '保存失败') } finally { editCharLibrarySaving.value = false }
}
async function onDeleteCharLibrary(item) {
  try { await ElMessageBox.confirm(`确定删除公共角色「${(item.name || '未命名').slice(0, 20)}」吗？`, '删除确认', { type: 'warning', confirmButtonText: '删除', cancelButtonText: '取消' }) } catch { return }
  try { await characterLibraryAPI.delete(item.id); ElMessage.success('已删除'); loadCharLibraryList() } catch (e) { ElMessage.error(e.message || '删除失败') }
}

// 公共场景库
const showSceneLibrary = ref(false)
const sceneLibraryList = ref([])
const sceneLibraryLoading = ref(false)
const sceneLibraryPage = ref(1)
const sceneLibraryPageSize = ref(20)
const sceneLibraryTotal = ref(0)
const sceneLibraryKeyword = ref('')
const showEditSceneLibrary = ref(false)
const editSceneLibraryForm = ref(null)
const editSceneLibrarySaving = ref(false)
let sceneLibraryKeywordTimer = null

async function loadSceneLibraryList() {
  sceneLibraryLoading.value = true
  try {
    const res = await sceneLibraryAPI.list({ page: sceneLibraryPage.value, page_size: sceneLibraryPageSize.value, keyword: sceneLibraryKeyword.value || undefined, global: 1 })
    sceneLibraryList.value = res?.items ?? []
    const p = res?.pagination ?? {}
    sceneLibraryTotal.value = p.total ?? 0
    if (p.page != null) sceneLibraryPage.value = p.page
    if (p.page_size != null) sceneLibraryPageSize.value = p.page_size
  } catch { sceneLibraryList.value = [] } finally { sceneLibraryLoading.value = false }
}
function debouncedLoadSceneLibrary() {
  if (sceneLibraryKeywordTimer) clearTimeout(sceneLibraryKeywordTimer)
  sceneLibraryKeywordTimer = setTimeout(() => { sceneLibraryPage.value = 1; loadSceneLibraryList() }, 300)
}
function openEditSceneLibrary(item) {
  editSceneLibraryForm.value = { id: item.id, location: item.location ?? '', time: item.time ?? '', category: item.category ?? '', description: item.description ?? '', tags: item.tags ?? '', image_url: item.image_url ?? '', local_path: item.local_path ?? null, imgUploading: false, imgGenerating: false }
  showEditSceneLibrary.value = true
}
async function submitEditSceneLibrary() {
  if (!editSceneLibraryForm.value?.id) return
  editSceneLibrarySaving.value = true
  try {
    await sceneLibraryAPI.update(editSceneLibraryForm.value.id, { location: editSceneLibraryForm.value.location, time: editSceneLibraryForm.value.time || null, category: editSceneLibraryForm.value.category || null, description: editSceneLibraryForm.value.description || null, tags: editSceneLibraryForm.value.tags || null, image_url: editSceneLibraryForm.value.image_url || null, local_path: editSceneLibraryForm.value.local_path ?? null })
    ElMessage.success('已保存')
    showEditSceneLibrary.value = false
    loadSceneLibraryList()
  } catch (e) { ElMessage.error(e.message || '保存失败') } finally { editSceneLibrarySaving.value = false }
}
async function onDeleteSceneLibrary(item) {
  const name = (item.location || item.time || '未命名').slice(0, 20)
  try { await ElMessageBox.confirm(`确定删除公共场景「${name}」吗？`, '删除确认', { type: 'warning', confirmButtonText: '删除', cancelButtonText: '取消' }) } catch { return }
  try { await sceneLibraryAPI.delete(item.id); ElMessage.success('已删除'); loadSceneLibraryList() } catch (e) { ElMessage.error(e.message || '删除失败') }
}

// 公共道具库
const showPropLibrary = ref(false)
const propLibraryList = ref([])
const propLibraryLoading = ref(false)
const propLibraryPage = ref(1)
const propLibraryPageSize = ref(20)
const propLibraryTotal = ref(0)
const propLibraryKeyword = ref('')
const showEditPropLibrary = ref(false)
const editPropLibraryForm = ref(null)
const editPropLibrarySaving = ref(false)
let propLibraryKeywordTimer = null

async function loadPropLibraryList() {
  propLibraryLoading.value = true
  try {
    const res = await propLibraryAPI.list({ page: propLibraryPage.value, page_size: propLibraryPageSize.value, keyword: propLibraryKeyword.value || undefined, global: 1 })
    propLibraryList.value = res?.items ?? []
    const p = res?.pagination ?? {}
    propLibraryTotal.value = p.total ?? 0
    if (p.page != null) propLibraryPage.value = p.page
    if (p.page_size != null) propLibraryPageSize.value = p.page_size
  } catch { propLibraryList.value = [] } finally { propLibraryLoading.value = false }
}
function debouncedLoadPropLibrary() {
  if (propLibraryKeywordTimer) clearTimeout(propLibraryKeywordTimer)
  propLibraryKeywordTimer = setTimeout(() => { propLibraryPage.value = 1; loadPropLibraryList() }, 300)
}
function openEditPropLibrary(item) {
  editPropLibraryForm.value = { id: item.id, name: item.name ?? '', category: item.category ?? '', description: item.description ?? '', tags: item.tags ?? '', image_url: item.image_url ?? '', local_path: item.local_path ?? null, imgUploading: false, imgGenerating: false }
  showEditPropLibrary.value = true
}
async function submitEditPropLibrary() {
  if (!editPropLibraryForm.value?.id) return
  editPropLibrarySaving.value = true
  try {
    await propLibraryAPI.update(editPropLibraryForm.value.id, { name: editPropLibraryForm.value.name, category: editPropLibraryForm.value.category || null, description: editPropLibraryForm.value.description || null, tags: editPropLibraryForm.value.tags || null, image_url: editPropLibraryForm.value.image_url || null, local_path: editPropLibraryForm.value.local_path ?? null })
    ElMessage.success('已保存')
    showEditPropLibrary.value = false
    loadPropLibraryList()
  } catch (e) { ElMessage.error(e.message || '保存失败') } finally { editPropLibrarySaving.value = false }
}
async function onDeletePropLibrary(item) {
  try { await ElMessageBox.confirm(`确定删除公共道具「${(item.name || '未命名').slice(0, 20)}」吗？`, '删除确认', { type: 'warning', confirmButtonText: '删除', cancelButtonText: '取消' }) } catch { return }
  try { await propLibraryAPI.delete(item.id); ElMessage.success('已删除'); loadPropLibraryList() } catch (e) { ElMessage.error(e.message || '删除失败') }
}

const showNewDialog = ref(false)
const newForm = ref({ title: '', description: '', aspect_ratio: '16:9' })
const newSaving = ref(false)
const isAdmin = readAuthUser()?.console_access === true
const importing = ref(false)
const importFileInput = ref(null)

function retryWorkspaceFailures() {
  loadList(workspaceFailures.value)
}

function loadList(labels) {
  cancelWorkspaceLoad?.()
  const controller = new AbortController()
  const options = { signal: controller.signal, errorHandledLocally: true }
  const active = () => cancelWorkspaceLoad === cancel
  const loaders = [
    ['短剧项目', () => loadAllProjects(params => dramaAPI.list({ ...params, view: 'summary' }, options), {
      onPage: ({ items }) => { if (active()) dramas.value = items },
    })],
    ['全能制作', () => omniVideoAPI.listSequences(options), result => { omniProjects.value = result ?? [] }],
    ['纯画布', () => creativeBoardAPI.list(options), result => { creativeBoards.value = result ?? [] }],
    ['媒体素材', () => omniVideoAPI.assets({ page: 1, page_size: 40 }, options), result => { workspaceAssets.value = result?.items ?? [] }],
    ['已完成视频', () => videosAPI.list({ page: 1, page_size: 12, status: 'completed' }, options), result => { workspaceVideos.value = result?.items ?? [] }],
    ['主页背景', () => videosAPI.defaultHomepageVideos(options), result => {
      defaultHeroVideos.value = Array.isArray(result) ? result : (result?.items ?? [])
      heroVideoFailed.value = false
    }],
  ]
  const selectedLoaders = labels ? loaders.filter(([label]) => labels.includes(label)) : loaders
  workspacePending.value = selectedLoaders.map(([label]) => label)
  workspaceFailures.value = []
  const timer = window.setTimeout(() => {
    workspaceFailures.value = [...workspaceFailures.value, ...workspacePending.value]
    workspacePending.value = []
    cancel()
  }, WORKSPACE_LOAD_TIMEOUT_MS)
  function cancel() {
    cancelWorkspaceLoad = undefined
    window.clearTimeout(timer)
    controller.abort()
  }
  cancelWorkspaceLoad = cancel

  void Promise.all(selectedLoaders.map(async ([label, read, apply]) => {
    try {
      const result = await read()
      if (active()) apply?.(result)
    } catch (_) {
      if (active()) workspaceFailures.value.push(label)
    } finally {
      if (active()) workspacePending.value = workspacePending.value.filter(item => item !== label)
    }
  })).then(() => {
    if (!active()) return
    window.clearTimeout(timer)
    cancelWorkspaceLoad = undefined
  })
}

function formatStatus(status) {
  const map = { draft: '草稿', published: '已发布', archived: '已归档', generating: '生成中' }
  return map[status] || status || '草稿'
}

function totalStoryboards(d) {
  return (d.episodes || []).reduce((sum, ep) => sum + (ep.storyboards?.length || 0), 0)
}

function goNewProject() {
  showNewDialog.value = true
}

function resetNewForm() {
  newForm.value = { title: '', description: '', aspect_ratio: '16:9' }
}

async function submitNew() {
  const title = newForm.value.title?.trim()
  if (!title) return
  newSaving.value = true
  try {
    const drama = await dramaAPI.create({ title, description: newForm.value.description?.trim() || undefined, metadata: { aspect_ratio: newForm.value.aspect_ratio || '16:9' } })
    showNewDialog.value = false
    ElMessage.success('项目已创建')
    loadList()
    router.push('/film/' + drama.id)
  } catch (e) {
    ElMessage.error(e.message || '创建失败')
  } finally {
    newSaving.value = false
  }
}

function openProject(id) {
  router.push('/drama/' + id)
}

function openOmniProject(id) {
  router.push({ path: '/free-create', query: { sequence_id: id } })
}

async function deleteOmniProject(project) {
  try {
    await ElMessageBox.confirm(`删除“${project.name || '未命名全能项目'}”？已生成成片和素材会保留，正在生成的任务会继续完成。`, '删除全能项目', { type: 'warning' })
    await omniVideoAPI.deleteSequence(project.id)
    ElMessage.success('全能项目已删除，可在账户菜单「已删除项目」中找回')
    loadList()
  } catch (_) {}
}

async function manageDeletedOmniProjects() {
  try {
    const projects = await omniVideoAPI.listDeletedSequences()
    if (!projects.length) return ElMessage.info('没有已删除的全能项目')
    const lines = projects.map((item) => `${item.id}：${item.name || '未命名全能项目'}（${item.shot_count || 0} 个镜头）`).join('\n')
    const { value } = await ElMessageBox.prompt(`${lines}\n\n输入项目 ID 恢复；输入 purge:ID 永久清理（成片与素材保留）。`, '已删除全能项目', { inputPlaceholder: '例如：12 或 purge:12' })
    const valueText = String(value || '').trim()
    if (!valueText) return
    const purge = valueText.startsWith('purge:'); const id = Number(purge ? valueText.slice(6) : valueText)
    if (!projects.some((item) => item.id === id)) throw new Error('请输入列表中的项目 ID')
    if (purge) await omniVideoAPI.purgeSequence(id); else await omniVideoAPI.restoreSequence(id)
    ElMessage.success(purge ? '项目编排已永久清理，成片与素材仍保留' : '全能项目已恢复')
    loadList()
  } catch (error) { if (error !== 'cancel') ElMessage.error(error.message || '操作失败') }
}

function triggerImport() {
  importFileInput.value?.click()
}

async function onImportFile(e) {
  const file = e.target.files?.[0]
  if (!file) return
  e.target.value = ''
  if (!file.name.endsWith('.zip')) {
    ElMessage.error('请选择 .zip 格式的文件')
    return
  }
  importing.value = true
  try {
    const data = await dramaAPI.importDrama(file)
    ElMessage.success(`导入成功：${data?.title || '项目'}`) 
    loadList()
  } catch (e) {
    const msg = e.response?.data?.message || e.message || '导入失败'
    ElMessage.error(msg)
  } finally {
    importing.value = false
  }
}

async function onDelete(d) {
  try {
    await ElMessageBox.confirm(
      `确定要删除项目「${(d.title || '未命名').slice(0, 20)}${(d.title && d.title.length > 20) ? '…' : ''}」吗？此操作不可恢复。`,
      '删除确认',
      { type: 'warning', confirmButtonText: '删除', cancelButtonText: '取消' }
    )
  } catch {
    return
  }
  try {
    await dramaAPI.delete(d.id)
    ElMessage.success('已删除')
    loadList()
  } catch (e) {
    ElMessage.error(e.message || '删除失败')
  }
}

function recoverWorkspace() {
  if (!workspacePending.value.length && workspaceFailures.value.length) retryWorkspaceFailures()
}
function checkCreatedProject(event) {
  if (['/dramas', '/creative-boards', '/omni-video-sequences'].includes(event.detail?.route)) loadList()
}
onMounted(() => {
  window.addEventListener('lmd:network-restored', recoverWorkspace)
  window.addEventListener('lmd:submission-found', checkCreatedProject)
  loadList()
  applyRouteIntent()
})
watch(() => route.query, applyRouteIntent)

onBeforeUnmount(() => {
  imageQueries.abort()
  window.removeEventListener('lmd:network-restored', recoverWorkspace)
  window.removeEventListener('lmd:submission-found', checkCreatedProject)
})

onBeforeUnmount(() => {
  cancelWorkspaceLoad?.()
  stopHeroRotation()
  window.clearTimeout(heroVideoRevealTimer)
  window.clearTimeout(heroVideoTransitionTimer)
  pauseInactiveHeroVideos('')
})
</script>

<style scoped>
.workspace-feedback {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: center;
  gap: .5rem 1rem;
  padding: .65rem 1rem;
  background: var(--bg-panel, #171821);
  color: var(--text-primary, #e4e4e7);
}
.workspace-feedback button {
  padding: .35rem .75rem;
  border: 1px solid currentColor;
  border-radius: .4rem;
  background: transparent;
  color: inherit;
  cursor: pointer;
}
.film-list { min-height: 100vh; min-height: 100dvh; }
.media-showcase { display: none; }
.media-stage {
  --stage-gutter: clamp(40px, 5vw, 112px);
  --stage-inset: clamp(20px, 4vh, 48px);
  display: grid;
  grid-template-columns: minmax(0, 1fr) clamp(320px, 26vw, 400px);
  gap: var(--ui-space-8);
  align-items: center;
  position: relative;
  isolation: isolate;
  min-height: calc(100vh - var(--ui-header-height));
  min-height: calc(100dvh - var(--ui-header-height));
  padding: var(--stage-inset) var(--stage-gutter);
  color: var(--text-on-media);
  background: var(--stage-bg);
}
.media-stage::before { content: none; }
.media-canvas { overflow: hidden; }
.media-canvas > video {
  width: 100%;
  height: 100%;
  object-fit: cover;
  object-position: center 42%;
}
.media-empty-motion {
  position: absolute;
  inset: 0;
  background: url('/images/login-cinematic-stage.png') center 58% / cover no-repeat;
}
.media-stage-shade {
  position: absolute;
  z-index: 1;
  inset: 0;
  pointer-events: none;
  background:
    linear-gradient(90deg, rgba(5, 7, 14, .92), rgba(5, 8, 16, .74) 30%, rgba(5, 8, 16, .14) 58%, rgba(5, 8, 16, .54)),
    linear-gradient(0deg, rgba(4, 6, 12, .72), transparent 50%, rgba(4, 6, 12, .24));
}
.media-stage-content {
  position: relative;
  z-index: 2;
  min-width: 0;
  width: min(100%, 30rem);
}
.media-stage-content h2 {
  margin: 0;
  font-size: clamp(2.5rem, 4.3vw, 4.5rem);
  font-weight: 700;
  line-height: 1.18;
  letter-spacing: -.035em;
  text-shadow: 0 4px 24px rgb(0 0 0 / 24%);
}
.focus-current {
  display: grid;
  gap: 6px;
  margin: clamp(24px, 4vh, 40px) 0 22px;
  color: var(--text-on-media-muted);
  font-size: var(--ui-body);
  line-height: 1.5;
}
.focus-current span {
  display: flex;
  align-items: center;
  gap: 8px;
  color: #9ff6df;
  font-size: var(--ui-caption);
  font-weight: 600;
}
.focus-current span::before {
  content: '';
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: currentColor;
}
.focus-current b {
  display: -webkit-box;
  overflow: hidden;
  overflow-wrap: anywhere;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  color: var(--text-on-media);
  font-size: clamp(1.25rem, 1.6vw, 1.625rem);
  font-weight: 600;
  line-height: 1.4;
}
.focus-current em { font-style: normal; }
.focus-current--empty { display: block; font-size: 1rem; }
.stage-actions, .stage-playback, .hero-video-controls, .hero-mode-switch {
  display: flex;
  align-items: center;
}
.stage-actions { flex-wrap: wrap; gap: 12px; }
.stage-actions .el-button {
  margin: 0;
  min-height: 46px;
  padding-inline: clamp(18px, 2vw, 28px);
}
.stage-actions .el-icon { margin-inline-end: 7px; font-size: 18px; }
.stage-playback { flex-wrap: wrap; gap: 12px 20px; margin-top: 24px; }
.hero-mode-switch, .hero-video-controls button {
  border: 1px solid rgb(255 255 255 / 24%);
  border-radius: 32px;
  background: rgb(6 10 18 / 62%);
}
.hero-mode-switch { padding: 3px; }
.hero-mode-switch button, .hero-video-controls button {
  color: var(--text-on-media-muted);
  cursor: pointer;
  transition: background-color var(--ui-motion-fast), color var(--ui-motion-fast);
}
.hero-mode-switch button {
  min-height: 32px;
  padding: 4px 14px;
  border: 0;
  border-radius: inherit;
  background: none;
  font-size: var(--ui-caption);
}
.hero-mode-switch button:not(.active):hover, .hero-video-controls button:hover {
  color: white;
  background: rgb(255 255 255 / 15%);
}
.hero-mode-switch button.active { color: #0b0f17; background: white; font-weight: 600; }
.hero-video-controls { gap: 8px; }
.hero-video-controls button { width: 34px; height: 34px; padding: 0; }
.hero-video-count { min-width: 42px; text-align: center; font-size: var(--ui-caption); font-variant-numeric: tabular-nums; }
.stage-data {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  max-width: 23rem;
  margin: clamp(28px, 5vh, 48px) 0 0;
  padding-top: 20px;
  border-top: 1px solid rgb(255 255 255 / 22%);
}
.stage-data dt { font-size: 1.5rem; font-weight: 600; font-variant-numeric: tabular-nums; line-height: 1.25; }
.stage-data dd { margin: 4px 0 0; color: var(--text-on-media-muted); font-size: var(--ui-caption); }

/* 项目入口和记录面板共用同一列，标题再长也不会压住左侧操作。 */
.project-rail, .records-panel {
  position: relative;
  z-index: 2;
  min-width: 0;
  grid-column: 2;
  grid-row: 1;
}
.recent-stack, .records-panel {
  border: 1px solid rgb(255 255 255 / 16%);
  border-radius: var(--ui-radius-dialog);
  background: rgb(10 15 25 / 82%);
  box-shadow: var(--ui-shadow-dialog);
  backdrop-filter: blur(18px);
}
.recent-stack { padding: 0 8px 8px; }
.recent-stack > p {
  margin: 0 12px 6px;
  padding: 19px 0 16px;
  border-bottom: 1px solid rgb(255 255 255 / 13%);
  font-size: 1rem;
  font-weight: 600;
  line-height: 24px;
}
.records-jump {
  position: absolute;
  z-index: 1;
  top: 12px;
  right: 14px;
  display: inline-flex;
  align-items: center;
  gap: 8px;
  min-height: 36px;
  padding: 4px 8px;
  border: 0;
  border-radius: var(--ui-radius-control);
  background: transparent;
  color: var(--text-on-media-muted);
  font-size: var(--ui-caption);
  cursor: pointer;
  transition: background-color var(--ui-motion-fast), color var(--ui-motion-fast);
}
.records-jump b {
  padding: 1px 8px;
  border-radius: 6px;
  background: rgb(255 255 255 / 11%);
  color: var(--text-on-media);
  font-variant-numeric: tabular-nums;
  font-weight: 500;
}
.records-jump::after { content: '›'; font-size: 18px; line-height: 1; }
.records-jump:hover, .recent-stack button:hover, .record-row:is(:hover, :focus-within) {
  color: white;
  background: rgb(255 255 255 / 8%);
}
.recent-stack button {
  display: grid;
  grid-template-columns: 56px minmax(0, 1fr) auto;
  gap: 14px;
  align-items: center;
  width: 100%;
  padding: 12px;
  border: 0;
  border-radius: 10px;
  background: none;
  color: inherit;
  text-align: left;
  cursor: pointer;
  transition: background-color var(--ui-motion-fast);
}
.recent-thumb, .record-thumb {
  position: relative;
  display: grid;
  place-items: center;
  overflow: hidden;
  border-radius: var(--ui-radius-control);
  background: rgb(154 160 232 / 14%);
  color: var(--text-on-media-muted);
}
.recent-thumb { height: 60px; }
.recent-thumb img, .recent-thumb video, .record-thumb img, .record-thumb video {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  object-fit: cover;
}
.recent-stack button > div, .record-title {
  display: grid;
  min-width: 0;
  gap: 3px;
  font-size: var(--ui-caption);
  line-height: 1.45;
}
.recent-stack b, .recent-stack em, .record-title b, .record-title em {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.recent-stack b, .record-title b { font-size: 1rem; font-weight: 600; }
.recent-stack em, .record-title em, .recent-stack i, .record-thumb i { color: var(--text-on-media-muted); font-style: normal; }
.recent-stack button > i { transition: transform var(--ui-motion-fast) var(--ui-ease-out); }

.project-rail.is-empty { align-self: start; }
.records-jump:only-child {
  top: 0;
  right: 0;
  padding-inline: 14px;
  border: 1px solid rgb(255 255 255 / 20%);
  background: rgb(10 15 25 / 74%);
}
.showing-records .media-stage { grid-template-columns: minmax(0, 1fr) min(58vw, 62rem); }
.projects-wrap.showing-records .project-rail { display: none; }
.records-panel {
  display: flex;
  flex-direction: column;
  gap: 16px;
  height: calc(100vh - var(--ui-header-height) - 2 * var(--stage-inset));
  height: calc(100dvh - var(--ui-header-height) - 2 * var(--stage-inset));
  min-height: 24rem;
  padding: clamp(16px, 1.6vw, 28px);
  background: rgb(11 16 26 / 95%);
  overflow-y: auto;
}
.records-heading {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(15rem, 45%) auto;
  align-items: center;
  gap: 14px;
}
.records-heading p { margin: 0 0 2px; color: #9ff6df; font-size: var(--ui-caption); }
.records-heading h2 { margin: 0; font-size: 1.5rem; }
.record-search {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 0 12px;
  border: 1px solid rgb(255 255 255 / 18%);
  border-radius: var(--ui-radius-control);
  background: rgb(255 255 255 / 5%);
  color: var(--text-muted);
}
.record-search:focus-within { border-color: var(--ui-focus); }
.record-search input {
  width: 100%;
  min-width: 0;
  min-height: 38px;
  padding: 0;
  border: 0;
  outline: 0;
  background: none;
  color: var(--text-primary);
  font-size: var(--ui-body);
}
.record-search input::placeholder { color: var(--text-faint); }
.records-close {
  display: grid;
  place-items: center;
  width: 38px;
  height: 38px;
  padding: 0;
  border: 0;
  border-radius: var(--ui-radius-control);
  background: var(--bg-raised);
  color: var(--text-muted);
  font-size: 22px;
  cursor: pointer;
}
.filter-groups, .record-filters { display: flex; align-items: center; flex-wrap: wrap; }
.filter-groups { justify-content: space-between; gap: 8px 16px; }
.record-filters { gap: 4px; }
.record-filters button {
  min-height: 34px;
  padding: 4px 12px;
  border: 0;
  border-radius: 7px;
  background: none;
  color: var(--text-muted);
  font-size: var(--ui-caption);
  cursor: pointer;
  transition: background-color var(--ui-motion-fast);
}
.record-filters button:hover, .records-close:hover { background: var(--bg-hover); color: white; }
.record-filters button.active { background: rgb(151 138 255 / 24%); color: white; font-weight: 600; }
.record-list {
  flex: 1 0 7rem;
  overflow-y: auto;
  border-top: 1px solid rgb(255 255 255 / 14%);
  scroll-padding-block: 6px;
}
.record-row {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 40px;
  align-items: center;
  border-bottom: 1px solid rgb(255 255 255 / 10%);
}
.record-open {
  display: grid;
  grid-template-columns: 24px 76px minmax(0, 1fr) auto;
  align-items: center;
  gap: 14px;
  padding: 12px 14px 12px 4px;
  border: 0;
  background: none;
  color: inherit;
  text-align: left;
  cursor: pointer;
}
.record-open:focus-visible { outline-offset: -3px !important; }
.record-index, .record-meta { color: var(--text-muted); font-size: var(--ui-caption); font-variant-numeric: tabular-nums; }
.record-thumb { height: 60px; }
.record-arrow { display: none; }
.record-actions { padding-right: 6px; }
.record-actions .el-button { width: 34px; height: 34px; min-height: 34px; }
.record-no-result {
  display: grid;
  flex: 1;
  place-content: center;
  justify-items: center;
  gap: 12px;
  font-size: var(--ui-body);
  text-align: center;
}
.record-no-result span { color: var(--text-muted); }

@media (max-width: 70rem) {
  .media-stage, .showing-records .media-stage { grid-template-columns: minmax(0, 1fr); }
  .media-stage-content, .project-rail, .records-panel { grid-column: 1; grid-row: 1; }
  .project-rail { align-self: start; }
  .recent-stack, .showing-records .media-stage-content { display: none; }
  .records-jump { right: 0; top: 0; background: rgb(10 15 25 / 74%); }
  .records-panel {
    height: calc(100vh - 146px - 2 * var(--stage-inset));
    height: calc(100dvh - 146px - 2 * var(--stage-inset));
  }
}
/* Keep the records shortcut clear of the mobile hero title. */
@media (max-width: 52rem) {
  .media-stage { --stage-gutter: 16px; --stage-inset: 16px; align-items: start; }
  .media-stage-shade { background: linear-gradient(90deg, rgb(5 7 14 / 90%), rgb(5 7 14 / 52%)); }
  .media-stage-content { padding-top: 7.5rem; }
  .records-heading { grid-template-columns: 1fr auto; gap: 10px; }
  .records-close { grid-column: 2; grid-row: 1; }
  .record-search { grid-column: 1 / -1; }
  .records-panel { padding: 14px; gap: 12px; height: calc(100vh - 132px); height: calc(100dvh - 132px); }
  .record-open { grid-template-columns: 56px minmax(0, 1fr); gap: 10px; padding-inline: 2px 8px; }
  .record-index, .record-meta { display: none; }
  .record-actions { padding-right: 2px; }
  .record-filters button { padding-inline: 8px; }
}
@media (max-width: 30rem) {
  .media-stage-content h2 { font-size: clamp(2rem, 10vw, 2.75rem); }
  .stage-actions .el-button { min-height: 42px; padding-inline: 14px; }
  .stage-data { max-width: 100%; }
  .stage-playback { gap: 12px; }
  .hero-mode-switch button { padding-inline: 10px; }
  .hero-video-controls { gap: 4px; }
  .record-open { grid-template-columns: minmax(0, 1fr); }
  .record-thumb { display: none; }
}
@media (max-height: 600px) {
  .media-stage-content { padding-top: 56px; }
  .focus-current, .stage-data, .stage-playback { margin-block: 16px; }
}
@media (max-width: 360px) {
  .record-filters button { padding-inline: 5px; }
}
@media (prefers-reduced-motion: no-preference) {
  .records-panel { animation: records-in var(--ui-motion-standard) var(--ui-ease-out); }
  .recent-stack button:hover > i { transform: translateX(3px); }
  .media-empty-motion { animation: stage-drift 24s ease-in-out infinite alternate; }
}
@keyframes records-in { from { opacity: .6; transform: translateX(14px); } }
@keyframes stage-drift { to { transform: scale(1.035); } }
@media (prefers-reduced-transparency: reduce) {
  .recent-stack, .records-panel { background: #0b101a; backdrop-filter: none; }
}

/* 公共库弹窗 */
:global(.library-dialog .el-dialog__body) { padding-top: 8px; }

/* 编辑弹框内图片区 */
.lib-img-editor { display: flex; align-items: center; gap: 14px; }
.lib-img-thumb { width: 88px; height: 88px; border-radius: 8px; overflow: hidden; cursor: zoom-in; background: var(--bg-inner, #1c1c1e); border: 1px solid var(--border-color, #27272a); display: flex; align-items: center; justify-content: center; flex-shrink: 0; }
.lib-img-thumb img { width: 100%; height: 100%; object-fit: cover; }
.lib-img-empty { color: var(--text-faint, #52525b); font-size: 26px; }
.lib-img-btns { display: flex; flex-direction: column; gap: 8px; }
.library-toolbar { margin-bottom: 12px; }
.library-list {
  min-height: 200px;
  max-height: 420px;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.library-item {
  display: flex;
  gap: 12px;
  padding: 10px;
  background: #1c1c1e;
  border: 1px solid #27272a;
  border-radius: 8px;
}
.library-item-cover {
  width: 72px;
  height: 72px;
  flex-shrink: 0;
  border-radius: 6px;
  overflow: hidden;
  background: #27272a;
  display: flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
}
.library-item-cover img { width: 100%; height: 100%; object-fit: cover; }
.library-item-placeholder { font-size: 0.8rem; color: #71717a; }
.library-item-info { flex: 1; min-width: 0; }
.library-item-name { font-weight: 500; margin-bottom: 4px; color: #fafafa; }
.library-item-desc { font-size: 0.85rem; color: #a1a1aa; margin-bottom: 8px; }
.library-item-actions { display: flex; gap: 8px; }
.library-empty { text-align: center; color: #71717a; padding: 40px 20px; }
.library-pagination { margin-top: 12px; display: flex; justify-content: center; }

html.light .library-item {
  background: #faf9ff;
  border-color: #e5e7eb;
}
html.light .library-item-name { color: #1e1b4b; }
html.light .library-item-desc { color: #4b5563; }
html.light .library-empty { color: #6b7280; }
html.light .lib-img-thumb {
  background: #f3f4f6;
  border-color: #e5e7eb;
}
html.light .lib-img-empty { color: #9ca3af; }
/* ===== 图片放大预览 ===== */
.image-preview-overlay {
  position: fixed;
  inset: 0;
  background: rgba(0,0,0,.85);
  display: flex;
  align-items: center;
  justify-content: center;
  z-index: 9999;
  cursor: zoom-out;
}
.image-preview-img {
  max-width: 90vw;
  max-height: 90vh;
  border-radius: 8px;
  object-fit: contain;
}
/* 媒体是舞台背景层，不能进入普通文档流把首屏文字推到视口外。 */
.media-stage>.media-canvas{position:absolute;z-index:0;inset:0;isolation:isolate}
/* 视频节点按作品固定挂载。新视频完成首帧绘制后才替换旧视频。 */
.media-canvas>.hero-video-layer{position:absolute;inset:0;z-index:1;opacity:0;pointer-events:none;transition:opacity 160ms linear}
.media-canvas>.hero-video-layer.is-ready.is-current{z-index:2;opacity:1}
.media-canvas>.hero-video-layer.is-ready.is-incoming{z-index:3;opacity:1}
@media(prefers-reduced-motion:reduce){.media-canvas>.hero-video-layer{transition:none}}

:global(.new-project-dialog.el-dialog) {
  display: flex;
  flex-direction: column;
  margin-block: clamp(16px, (100vh - 520px) / 2, 120px);
  margin-block: clamp(16px, (100dvh - 520px) / 2, 120px);
  max-height: calc(100vh - 32px);
  max-height: calc(100dvh - 32px);
  padding: 0;
}
:global(.new-project-dialog .el-dialog__body) { overflow-y: auto; }
:global(.new-project-dialog .el-dialog__headerbtn) { top: 8px; right: 8px; }
:global(.new-project-dialog .el-form-item:last-child) { margin-bottom: 0; }
.ratio-hint { margin: 6px 0 0; font-size: var(--ui-caption); color: var(--text-muted); }

.site-footer {
  padding: 16px 24px;
  color: var(--text-muted);
  text-align: center;
}
</style>
