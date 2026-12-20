<template>
  <div class="drama-detail" :class="{ 'resources-workspace': workspaceTab === 'resources' }">
    <header class="header">
      <div class="header-inner">
        <h1 class="logo" @click="router.push('/')">
          <span class="richi-brand-mark" aria-hidden="true"><img src="/brand/richi-logo-color.png" alt="" /></span>
          <span class="richi-brand-copy"><span class="project-brand-title">瑞池传媒短剧平台</span><span class="logo-sub">创作工作台</span></span>
        </h1>
        <span class="breadcrumb-sep">›</span>
        <span class="page-title">{{ drama?.title || '剧集管理' }}</span>
        <el-button class="btn-back-list" @click="router.push('/')">
          <el-icon><ArrowLeft /></el-icon>返回列表
        </el-button>
        <div class="header-actions">
          <AccountBalanceBadge />
          <el-button type="primary" @click="goCreate">
            <el-icon><VideoPlay /></el-icon>进入制作
          </el-button>
          <el-button type="primary" plain @click="goCanvasMode">
            <el-icon><Grid /></el-icon>画布模式
          </el-button>
        </div>
      </div>
    </header>

    <main v-if="loadError && !drama" class="page-status" role="alert">
      <p>{{ loadError }}</p><el-button @click="loadDrama">重新加载</el-button>
    </main>
    <main v-else class="main" v-loading="loading">
      <ProjectCollaborationBar v-if="drama" :key="String(drama.permissions?.collaboration_enabled)" :drama-id="dramaId" :snapshot-revision="drama.revision" @refresh="loadDrama" />
      <section class="project-summary" aria-label="项目概览">
        <div class="project-title-row"><h2>{{ drama?.title }}</h2><span class="project-episode-count">{{ episodes.length }} 集</span></div>
        <div class="project-synopsis">
          <p>{{ synopsisPreview || '从分集开始组织制作内容' }}</p>
          <button v-if="drama?.description" type="button" class="synopsis-toggle" @click="synopsisVisible = true">查看完整梗概 <span aria-hidden="true">↗</span></button>
        </div>
      </section>
      <nav class="project-workspace-tabs" aria-label="项目工作区">
        <button v-for="tab in [{v:'episodes',label:'分集'},{v:'resources',label:'制作资源'},{v:'results',label:'成果'},{v:'viral',label:'投流素材'},{v:'info',label:'成员与设置'}]" :key="tab.v" type="button" :class="{ active: workspaceTab === tab.v }" :aria-pressed="workspaceTab === tab.v" @click="selectWorkspaceTab(tab.v)">{{ tab.label }}</button>
      </nav>
      <ProjectResults v-if="workspaceTab === 'results'" :drama-id="dramaId" :episodes="episodes" />
      <ViralEditingWorkspace v-if="workspaceTab === 'viral'" :drama-id="dramaId" :can-edit="drama?.permissions?.can_edit !== false" />
      <div v-show="workspaceTab === 'info'" class="project-settings-layout">
      <!-- 基本信息 + 设置 -->
      <section v-show="workspaceTab === 'info'" class="section card info-section">
        <div class="section-header"><h3 class="section-title">项目设置</h3><span class="section-count">修改后自动保存</span></div>
        <el-form :disabled="drama?.permissions?.can_edit === false" :model="infoForm" label-position="top" class="info-form">
          <el-row :gutter="24">
            <el-col :span="12">
              <el-form-item label="标题">
                <el-input v-model="infoForm.title" placeholder="剧集标题" @blur="saveInfo" />
              </el-form-item>
            </el-col>
            <el-col :span="12">
              <el-form-item label="图片/视频风格">
                <el-select v-model="infoForm.style" clearable style="width: 100%" @change="saveInfo">
                  <el-option-group label="写实 / 影视">
                    <el-option label="写实" value="realistic" />
                    <el-option label="电影感" value="cinematic" />
                    <el-option label="纪录片" value="documentary" />
                    <el-option label="黑色电影" value="noir" />
                    <el-option label="复古胶片" value="retro film" />
                    <el-option label="恐怖" value="horror" />
                  </el-option-group>
                  <el-option-group label="动漫 / 卡通">
                    <el-option label="日本动漫" value="anime style" />
                    <el-option label="欧美漫画" value="comic style" />
                    <el-option label="卡通" value="cartoon" />
                  </el-option-group>
                  <el-option-group label="中国风格">
                    <el-option label="国画水墨" value="ink wash" />
                    <el-option label="中国风" value="chinese style" />
                    <el-option label="古装" value="historical" />
                    <el-option label="武侠" value="wuxia" />
                  </el-option-group>
                  <el-option-group label="绘画艺术">
                    <el-option label="水彩" value="watercolor" />
                    <el-option label="油画" value="oil painting" />
                    <el-option label="素描" value="sketch" />
                    <el-option label="版画" value="woodblock print" />
                    <el-option label="印象派" value="impressionist" />
                  </el-option-group>
                  <el-option-group label="幻想 / 科幻">
                    <el-option label="奇幻" value="fantasy" />
                    <el-option label="暗黑奇幻" value="dark fantasy" />
                    <el-option label="科幻" value="sci-fi" />
                    <el-option label="赛博朋克" value="cyberpunk" />
                    <el-option label="蒸汽朋克" value="steampunk" />
                    <el-option label="末世废土" value="post-apocalyptic" />
                  </el-option-group>
                  <el-option-group label="数字 / 现代">
                    <el-option label="3D 渲染" value="3d render" />
                    <el-option label="像素风" value="pixel art" />
                    <el-option label="低多边形" value="low poly" />
                    <el-option label="极简" value="minimalist" />
                    <el-option label="唯美梦幻" value="dreamy" />
                  </el-option-group>
                </el-select>
              </el-form-item>
            </el-col>
            <el-col :span="12">
              <el-form-item label="画面比例">
                <el-select v-model="infoForm.aspect_ratio" style="width: 100%" @change="saveInfo">
                  <el-option label="16:9 横屏（默认）" value="16:9" />
                  <el-option label="9:16 竖屏（短视频）" value="9:16" />
                  <el-option label="3:4 竖版" value="3:4" />
                  <el-option label="1:1 方形" value="1:1" />
                  <el-option label="4:3 传统横屏" value="4:3" />
                  <el-option label="21:9 宽银幕" value="21:9" />
                </el-select>
              </el-form-item>
            </el-col>
            <el-col :span="24">
              <el-form-item label="故事梗概">
                <el-input v-project-text="{ kind: 'dramas', id: dramaId, field: 'description' }" v-model="infoForm.description" type="textarea" :rows="8" placeholder="一句话描述故事梗概" @blur="saveInfo" />
              </el-form-item>
            </el-col>
          </el-row>
        </el-form>
      </section>
      <section v-if="workspaceTab === 'info'" class="section card members-section"><ProjectMembers :drama-id="dramaId" :permissions="drama?.permissions || {}" :members="drama?.members || []" @updated="loadDrama" /></section>
        </div>
        <ProjectDangerZone v-if="workspaceTab === 'info'" :drama-id="dramaId" :title="drama?.title || ''" :permissions="drama?.permissions || {}" :members="drama?.members || []" @updated="loadDrama" />

        <!-- 分集列表 -->
      <section v-show="workspaceTab === 'episodes'" class="section card episodes-section" :class="{ 'is-sparse': episodes.length > 0 && episodes.length <= 3, 'is-single': episodes.length === 1 }">
        <div class="section-header">
          <div class="section-title">分集列表</div>
          <span class="section-count">共 {{ episodes.length }} 集</span>
          <div class="episode-list-actions">
            <EpisodeBatchImportDialog v-if="drama?.permissions?.can_edit !== false" ref="episodeBatchImportDialogRef" :start-episode-number="nextEpisodeNumber" :import-episodes="onBatchImportEpisodes" />
            <el-button size="small" type="primary" :disabled="drama?.permissions?.can_edit === false" :loading="addingEpisode" @click="onAddEpisode">
              <el-icon><Plus /></el-icon>新增一集
            </el-button>
          </div>
        </div>
        <div v-if="episodes.length === 0" class="empty-tip">暂无分集</div>
        <div v-else class="episode-stage">
          <div class="episode-grid">
            <div
              v-for="ep in episodes"
              :key="ep.id"
              class="episode-card"
              @click="goEpisode(ep.id)"
            >
              <div class="episode-card-header">
                <span class="episode-num">第 {{ ep.episode_number ?? ep.number ?? '?' }} 集</span>
              </div>
              <div class="episode-title">{{ ep.title || '未命名' }}</div>
              <div class="episode-assignee" @click.stop><el-select :model-value="ep.assignee_user_id" :disabled="!drama?.permissions?.can_edit || !drama?.permissions?.collaboration_enabled" clearable placeholder="分配负责人" size="small" @change="value => assignEpisode(ep.id, value)"><el-option v-for="member in (drama?.members || []).filter(item => item.role !== 'viewer')" :key="member.id" :value="member.id" :label="member.display_name || member.username" /></el-select></div>
              <div class="episode-preview">{{ (ep.script_content || '').slice(0, 120) || '暂无剧本' }}</div>
              <div class="episode-stats">
                <span class="ep-stat">
                  <span class="ep-stat-num">{{ ep.storyboards?.length ?? 0 }}</span> 分镜
                </span>
                <span v-if="ep.status" class="ep-stat ep-stat--status" :class="'ep-status--' + ep.status">{{ epStatusLabel(ep.status) }}</span>
              </div>
              <div class="episode-actions">
                <button type="button" class="episode-enter">
                  <el-icon class="episode-enter-icon"><VideoPlay /></el-icon>
                  进入制作
                </button>
                <button type="button" class="episode-delete" :aria-label="`删除第 ${ep.episode_number ?? ep.number ?? '?'} 集`" :disabled="drama?.permissions?.can_edit === false || deletingEpisodeId === ep.id" @click.stop="onDeleteEpisode(ep)"><el-icon><Delete /></el-icon>{{ deletingEpisodeId === ep.id ? '删除中' : '删除' }}</button>
              </div>
            </div>
          </div>
        </div>
      </section>

      <!-- 本剧资源库（Tab 切换） -->
      <section v-show="workspaceTab === 'resources'" class="section card res-section">
        <nav class="res-tabbar" aria-label="资源分类">
          <button
            v-for="t in [{v:'char',label:'角色'},{v:'scene',label:'场景'},{v:'prop',label:'道具'},{v:'media',label:'项目素材'}]"
            :key="t.v"
            type="button"
            class="res-tab res-tab--lib"
            :class="{ active: activeResTab === t.v }"
            :aria-pressed="activeResTab === t.v"
            @click="selectResourceTab(t.v)"
          >{{ t.label }}</button>
        </nav>

        <div v-if="activeResTab !== 'media'" class="resource-toolbar">
          <el-input v-model="resourceKeyword" :placeholder="`搜索本项目${resourceLabel}`" clearable aria-label="搜索制作资源" />
          <span class="section-count">{{ projectResources.length }} 个{{ resourceLabel }}</span>
          <el-button v-if="drama?.permissions?.can_edit !== false" type="primary" @click="openImport(activeResTab)">从素材库导入</el-button>
        </div>
        <ProjectMediaResources v-if="activeResTab === 'media'" :drama-id="dramaId" />

        <!-- 本剧制作角色 -->
        <template v-if="activeResTab === 'char'">
          <div class="drama-res-list">
            <template v-if="projectResources.length">
              <div v-for="item in projectResources" :key="item.id" class="drama-res-item" role="button" :tabindex="drama?.permissions?.can_edit === false ? -1 : 0" :aria-label="`编辑${item.name || item.location || resourceLabel}`" :aria-disabled="drama?.permissions?.can_edit === false" @click="openResourceEditor(item)" @keydown.enter.prevent="openResourceEditor(item)" @keydown.space.prevent="openResourceEditor(item)">
                <div class="drama-res-cover">
                  <img v-if="item.image_url || item.local_path" :src="assetImageUrl(item)" alt="" />
                  <span v-else class="library-placeholder">暂无图</span>
                </div>
                <div class="drama-res-info">
                  <div class="drama-res-name">{{ item.name || '未命名' }}</div>
                  <div class="drama-res-meta" v-if="item.role">
                    <el-tag size="small" type="info">{{ item.role === 'main' ? '主角' : item.role === 'supporting' ? '配角' : item.role }}</el-tag>
                  </div>
                  <div class="drama-res-desc">{{ (item.description || item.prompt || '').slice(0, 80) }}</div>
                </div>
              </div>
            </template>
            <div v-else class="library-empty">{{ resourceKeyword ? '未找到匹配的角色' : '暂无角色，可从素材库导入，或在制作页创建' }}</div>
          </div>
        </template>

        <!-- 本剧制作场景 -->
        <template v-if="activeResTab === 'scene'">
          <div class="drama-res-list">
            <template v-if="projectResources.length">
              <div v-for="item in projectResources" :key="item.id" class="drama-res-item" role="button" :tabindex="drama?.permissions?.can_edit === false ? -1 : 0" :aria-label="`编辑${item.name || item.location || resourceLabel}`" :aria-disabled="drama?.permissions?.can_edit === false" @click="openResourceEditor(item)" @keydown.enter.prevent="openResourceEditor(item)" @keydown.space.prevent="openResourceEditor(item)">
                <div class="drama-res-cover">
                  <img v-if="item.image_url || item.local_path" :src="assetImageUrl(item)" alt="" />
                  <span v-else class="library-placeholder">暂无图</span>
                </div>
                <div class="drama-res-info">
                  <div class="drama-res-name">{{ item.location || '未命名' }}</div>
                  <div class="drama-res-meta" v-if="item.time">
                    <el-tag size="small" type="info">{{ item.time }}</el-tag>
                  </div>
                  <div class="drama-res-desc">{{ (item.description || item.prompt || '').slice(0, 80) }}</div>
                </div>
              </div>
            </template>
            <div v-else class="library-empty">{{ resourceKeyword ? '未找到匹配的场景' : '暂无场景，可从素材库导入，或在制作页创建' }}</div>
          </div>
        </template>

        <!-- 本剧制作道具 -->
        <template v-if="activeResTab === 'prop'">
          <div class="drama-res-list">
            <template v-if="projectResources.length">
              <div v-for="item in projectResources" :key="item.id" class="drama-res-item" role="button" :tabindex="drama?.permissions?.can_edit === false ? -1 : 0" :aria-label="`编辑${item.name || item.location || resourceLabel}`" :aria-disabled="drama?.permissions?.can_edit === false" @click="openResourceEditor(item)" @keydown.enter.prevent="openResourceEditor(item)" @keydown.space.prevent="openResourceEditor(item)">
                <div class="drama-res-cover">
                  <img v-if="item.image_url || item.local_path" :src="assetImageUrl(item)" alt="" />
                  <span v-else class="library-placeholder">暂无图</span>
                </div>
                <div class="drama-res-info">
                  <div class="drama-res-name">{{ item.name || '未命名' }}</div>
                  <div class="drama-res-meta" v-if="item.type">
                    <el-tag size="small" type="info">{{ item.type }}</el-tag>
                  </div>
                  <div class="drama-res-desc">{{ (item.description || item.prompt || '').slice(0, 80) }}</div>
                </div>
              </div>
            </template>
            <div v-else class="library-empty">{{ resourceKeyword ? '未找到匹配的道具' : '暂无道具，可从素材库导入，或在制作页创建' }}</div>
          </div>
        </template>
      </section>
    </main>

    <!-- 制作角色 编辑 -->
    <el-dialog v-model="editDramaCharVisible" title="编辑制作角色" width="min(720px, 94vw)" top="5vh" @close="editDramaCharForm = null">
      <el-form v-if="editDramaCharForm" label-width="80px">
        <el-form-item label="图片">
          <div class="lib-img-editor">
            <div class="lib-img-thumb" @click="openPreview(assetImageUrl(editDramaCharForm))">
              <img v-if="editDramaCharForm.image_url || editDramaCharForm.local_path" :src="assetImageUrl(editDramaCharForm)" />
              <div v-else class="lib-img-empty"><el-icon><PictureFilled /></el-icon></div>
            </div>
            <div class="lib-img-btns">
              <el-button size="small" :loading="editDramaCharForm.imgUploading" @click="dramaCharFileRef.click()">上传图片</el-button>
              <el-button size="small" type="primary" :loading="editDramaCharForm.imgGenerating" @click="generateDramaCharImg">AI 生成</el-button>
            </div>
          </div>
          <input ref="dramaCharFileRef" type="file" accept="image/*" style="display:none" @change="uploadDramaCharImg" />
        </el-form-item>
        <el-form-item label="名称"><el-input v-model="editDramaCharForm.name" /></el-form-item>
        <el-form-item label="角色类型">
          <el-select v-model="editDramaCharForm.role" style="width:100%">
            <el-option label="主角" value="main" />
            <el-option label="配角" value="supporting" />
            <el-option label="次要角色" value="minor" />
          </el-select>
        </el-form-item>
        <el-form-item label="描述"><el-input v-model="editDramaCharForm.description" type="textarea" :rows="3" placeholder="角色背景描述" /></el-form-item>
        <el-form-item label="性格"><el-input v-model="editDramaCharForm.personality" placeholder="性格特征" /></el-form-item>
        <el-form-item label="外貌"><el-input v-model="editDramaCharForm.appearance" type="textarea" :rows="2" placeholder="外貌特征（影响图片生成）" /></el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="editDramaCharVisible = false">取消</el-button>
        <el-button type="primary" :loading="editDramaCharSaving" @click="saveDramaChar">保存</el-button>
      </template>
    </el-dialog>

    <!-- 制作场景 编辑 -->
    <el-dialog v-model="editDramaSceneVisible" title="编辑制作场景" width="min(720px, 94vw)" top="5vh" @close="editDramaSceneForm = null">
      <el-form v-if="editDramaSceneForm" label-width="80px">
        <el-form-item label="图片">
          <div class="lib-img-editor">
            <div class="lib-img-thumb" @click="openPreview(assetImageUrl(editDramaSceneForm))">
              <img v-if="editDramaSceneForm.image_url || editDramaSceneForm.local_path" :src="assetImageUrl(editDramaSceneForm)" />
              <div v-else class="lib-img-empty"><el-icon><PictureFilled /></el-icon></div>
            </div>
            <div class="lib-img-btns">
              <el-button size="small" :loading="editDramaSceneForm.imgUploading" @click="dramaSceneFileRef.click()">上传图片</el-button>
              <el-button size="small" type="primary" :loading="editDramaSceneForm.imgGenerating" @click="generateDramaSceneImg">AI 生成</el-button>
            </div>
          </div>
          <input ref="dramaSceneFileRef" type="file" accept="image/*" style="display:none" @change="uploadDramaSceneImg" />
        </el-form-item>
        <el-form-item label="地点"><el-input v-model="editDramaSceneForm.location" /></el-form-item>
        <el-form-item label="时间"><el-input v-model="editDramaSceneForm.time" placeholder="如：浅色/夜晚" /></el-form-item>
        <el-form-item label="描述"><el-input v-model="editDramaSceneForm.description" type="textarea" :rows="3" placeholder="场景描述" /></el-form-item>
        <el-form-item label="图片提示词"><el-input v-model="editDramaSceneForm.prompt" type="textarea" :rows="2" placeholder="图片生成用的详细提示词" /></el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="editDramaSceneVisible = false">取消</el-button>
        <el-button type="primary" :loading="editDramaSceneSaving" @click="saveDramaScene">保存</el-button>
      </template>
    </el-dialog>

    <!-- 制作道具 编辑 -->
    <el-dialog v-model="editDramaPropVisible" title="编辑制作道具" width="min(720px, 94vw)" top="5vh" @close="editDramaPropForm = null">
      <el-form v-if="editDramaPropForm" label-width="80px">
        <el-form-item label="图片">
          <div class="lib-img-editor">
            <div class="lib-img-thumb" @click="openPreview(assetImageUrl(editDramaPropForm))">
              <img v-if="editDramaPropForm.image_url || editDramaPropForm.local_path" :src="assetImageUrl(editDramaPropForm)" />
              <div v-else class="lib-img-empty"><el-icon><PictureFilled /></el-icon></div>
            </div>
            <div class="lib-img-btns">
              <el-button size="small" :loading="editDramaPropForm.imgUploading" @click="dramaPropFileRef.click()">上传图片</el-button>
              <el-button size="small" type="primary" :loading="editDramaPropForm.imgGenerating" @click="generateDramaPropImg">AI 生成</el-button>
            </div>
          </div>
          <input ref="dramaPropFileRef" type="file" accept="image/*" style="display:none" @change="uploadDramaPropImg" />
        </el-form-item>
        <el-form-item label="名称"><el-input v-model="editDramaPropForm.name" /></el-form-item>
        <el-form-item label="类型"><el-input v-model="editDramaPropForm.type" placeholder="如：关键道具、背景物件" /></el-form-item>
        <el-form-item label="描述"><el-input v-model="editDramaPropForm.description" type="textarea" :rows="3" placeholder="道具描述" /></el-form-item>
        <el-form-item label="图片提示词"><el-input v-model="editDramaPropForm.prompt" type="textarea" :rows="2" placeholder="图片生成用的详细提示词" /></el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="editDramaPropVisible = false">取消</el-button>
        <el-button type="primary" :loading="editDramaPropSaving" @click="saveDramaProp">保存</el-button>
      </template>
    </el-dialog>

    <!-- 从素材库导入 -->
    <el-dialog
      v-model="importVisible"
      :title="`选择${importType === 'char' ? '角色' : importType === 'scene' ? '场景' : '道具'}导入`"
      width="min(760px, 94vw)"
      top="4vh"
      :close-on-click-modal="!importing" :close-on-press-escape="!importing" :show-close="!importing"
      destroy-on-close
      @open="loadImportList"
    >
      <div class="library-toolbar">
        <el-input v-model="importKw" placeholder="搜索关键词" clearable style="width: 220px" @input="onImportKwInput" />
      </div>
      <p class="import-tip">导入后直接成为本项目的制作资源，保留素材库中的原始条目。</p>
      <div v-if="importError" class="resource-error" role="alert">{{ importError }}<el-button size="small" @click="loadImportList">重试</el-button></div>
      <div v-loading="importLoading" class="library-list import-list">
        <div v-for="item in importList" :key="item.id" class="library-item import-choice" :class="{ selected: importSelected(item), unavailable: resourceExists(item) }" role="checkbox" :aria-checked="importSelected(item)" :aria-label="item.name || item.location || '未命名素材'" :aria-disabled="resourceExists(item) || importing" :tabindex="resourceExists(item) || importing ? -1 : 0" @click="toggleImport(item)" @keydown.enter.prevent="toggleImport(item)" @keydown.space.prevent="toggleImport(item)">
          <span class="import-check" aria-hidden="true">{{ importSelected(item) ? '✓' : '' }}</span>
          <div class="library-item-cover">
            <img v-if="item.image_url || item.local_path" :src="assetImageUrl(item)" alt="" />
            <span v-else class="library-placeholder">暂无图</span>
          </div>
          <div class="library-item-info">
            <div class="library-item-name">
              {{ importType === 'scene' ? (item.location || item.time || '未命名') : (item.name || '未命名') }}
            </div>
            <div class="library-item-desc">{{ (item.description || item.prompt || '').slice(0, 80) }}</div>
            <small v-if="resourceExists(item)" class="import-existing">项目中已存在</small>
          </div>
        </div>
        <div v-if="!importLoading && !importError && importList.length === 0" class="library-empty">素材库暂无内容</div>
      </div>
      <div class="library-pagination">
        <el-pagination
          v-model:current-page="importPage"
          v-model:page-size="importPageSize"
          :total="importTotal"
          :page-sizes="[10, 20, 50]"
          layout="total, sizes, prev, pager, next"
          @current-change="loadImportList"
          @size-change="loadImportList"
        />
      </div>
      <template #footer>
        <span class="import-selection-count">已选择 {{ importSelection.length }} 项</span>
        <el-button :disabled="importing" @click="importVisible = false">取消</el-button>
        <el-button type="primary" :loading="importing" :disabled="!importSelection.length || drama?.permissions?.can_edit === false" @click="importSelectedResources">导入所选</el-button>
      </template>
    </el-dialog>

    <el-dialog v-model="synopsisVisible" title="故事梗概" width="min(720px, calc(100vw - 32px))" class="project-synopsis-dialog">
      <p class="full-synopsis">{{ drama?.description }}</p>
      <template #footer><el-button @click="synopsisVisible = false">关闭</el-button></template>
    </el-dialog>
    <!-- 图片预览 -->
    <Teleport to="body">
      <div v-if="previewUrl" class="image-preview-overlay" @click="previewUrl = null">
        <img :src="previewUrl" alt="" class="image-preview-img" @click.stop="previewUrl = null" />
      </div>
    </Teleport>
  </div>
</template>

<script setup>
import { captureProjectEdit } from '@/utils/projectSnapshots'
import request from '@/utils/request'
import ProjectCollaborationBar from '@/components/ProjectCollaborationBar.vue'
import ProjectMembers from '@/components/ProjectMembers.vue'
import ProjectResults from '@/components/ProjectResults.vue'
import ProjectDangerZone from '@/components/ProjectDangerZone.vue'
import { ref, reactive, onMounted, onBeforeUnmount, watch, computed } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { ElMessage, ElMessageBox } from 'element-plus'
import { ArrowLeft, VideoPlay, Plus, Delete, PictureFilled, Grid } from '@element-plus/icons-vue'
import AccountBalanceBadge from '@/components/AccountBalanceBadge.vue'
import EpisodeBatchImportDialog from '@/components/EpisodeBatchImportDialog.vue'
import ProjectMediaResources from '@/components/ProjectMediaResources.vue'
import ViralEditingWorkspace from '@/components/ViralEditingWorkspace.vue'
import { dramaAPI } from '@/api/drama'
import { characterLibraryAPI } from '@/api/characterLibrary'
import { sceneLibraryAPI } from '@/api/sceneLibrary'
import { propLibraryAPI } from '@/api/propLibrary'
import { uploadAPI } from '@/api/upload'
import { taskAPI } from '@/api/task'
import { monitorTask } from '@/utils/taskMonitor'
import { isTransient } from '@/utils/networkPolicy'
import { characterAPI } from '@/api/characters'
import { sceneAPI } from '@/api/scenes'
import { propAPI } from '@/api/props'
import { useGenerationTaskStore } from '@/stores/generationTaskStore'
import { stylePromptMetadataForSave, backfillDramaStylePromptMetadataIfNeeded } from '@/constants/styleOptions'

const route = useRoute()
const router = useRouter()
const generationTasks = useGenerationTaskStore()
const dramaId = Number(route.params.id)
const synopsisVisible = ref(false)
const synopsisPreview = computed(() => {
  const text = (drama.value?.description || '').replace(/\s+/g, ' ').trim()
  return text.length > 120 ? text.slice(0, 120) + '…' : text
})

// 制作资源编辑
const dramaCharFileRef  = ref(null)
const dramaSceneFileRef = ref(null)
const dramaPropFileRef  = ref(null)

const editDramaCharVisible = ref(false)
const editDramaCharForm    = ref(null)
const editDramaCharSaving  = ref(false)

const editDramaSceneVisible = ref(false)
const editDramaSceneForm    = ref(null)
const editDramaSceneSaving  = ref(false)

const editDramaPropVisible = ref(false)
const editDramaPropForm    = ref(null)
const editDramaPropSaving  = ref(false)
const episodeBatchImportDialogRef = ref(null)

function openEditDramaChar(item) {
  editDramaCharForm.value = {
    requestConfig: captureProjectEdit('characters', item.id),
    id: item.id, name: item.name ?? '', role: item.role ?? 'minor',
    description: item.description ?? '', personality: item.personality ?? '',
    appearance: item.appearance ?? '',
    image_url: item.image_url ?? '', local_path: item.local_path ?? null,
    imgUploading: false, imgGenerating: false
  }
  editDramaCharVisible.value = true
}
async function saveDramaChar() {
  if (!editDramaCharForm.value?.id) return
  editDramaCharSaving.value = true
  try {
    await characterAPI.update(editDramaCharForm.value.id, {
      name: editDramaCharForm.value.name,
      role: editDramaCharForm.value.role || null,
      description: editDramaCharForm.value.description || null,
      personality: editDramaCharForm.value.personality || null,
      appearance: editDramaCharForm.value.appearance || null,
    }, editDramaCharForm.value.requestConfig)
    ElMessage.success('已保存')
    editDramaCharVisible.value = false
    loadDrama()
  } catch (e) { ElMessage.error(e.message || '保存失败') }
  finally { editDramaCharSaving.value = false }
}
async function uploadDramaCharImg(event) {
  const file = event.target?.files?.[0]
  if (event.target) event.target.value = ''
  const form = editDramaCharForm.value
  if (!file || !form?.id) return
  form.imgUploading = true
  try {
    const res = await uploadAPI.uploadImage(file, { dramaId })
    const data = res?.data ?? res
    const url = data?.url || data?.path || data?.local_path
    if (!url) { ElMessage.error('上传未返回地址'); return }
    form.image_url = url
    form.local_path = data?.local_path ?? null
    await characterAPI.putImage(form.id, { image_url: url, local_path: data?.local_path ?? null })
    loadDrama()
    ElMessage.success('图片已更新')
  } catch (e) { ElMessage.error(e.message || '上传失败') }
  finally { form.imgUploading = false }
}
async function generateDramaCharImg() {
  const form = editDramaCharForm.value
  if (!form?.id || form.imgGenerating) return
  form.imgGenerating = true
  try {
    const res = await characterAPI.generateImage(form.id, null, null)
    const data = res?.data ?? res
    const taskId = data?.task_id
    if (!taskId) throw new Error('未返回任务ID')
    const task = await monitorTask(taskId, taskAPI.get, { maxAttempts: 300, interval: 1500, signal: viewRequests.signal })
    if (task.status === 'stopped') return
    if (task.status !== 'completed') throw new Error(task.error)
    form.image_url = task.result?.image_url || ''
    form.local_path = task.result?.local_path ?? null
    loadDrama()
    ElMessage.success('AI 图片已生成')
  } catch (e) { ElMessage.error(e.message || '生成失败') }
  finally { form.imgGenerating = false }
}

function openEditDramaScene(item) {
  editDramaSceneForm.value = {
    requestConfig: captureProjectEdit('scenes', item.id),
    id: item.id, location: item.location ?? '', time: item.time ?? '',
    description: item.description ?? '', prompt: item.prompt ?? '',
    image_url: item.image_url ?? '', local_path: item.local_path ?? null,
    imgUploading: false, imgGenerating: false
  }
  editDramaSceneVisible.value = true
}
async function saveDramaScene() {
  if (!editDramaSceneForm.value?.id) return
  editDramaSceneSaving.value = true
  try {
    await sceneAPI.update(editDramaSceneForm.value.id, {
      location: editDramaSceneForm.value.location,
      time: editDramaSceneForm.value.time || null,
      description: editDramaSceneForm.value.description || null,
      prompt: editDramaSceneForm.value.prompt || null,
    }, editDramaSceneForm.value.requestConfig)
    ElMessage.success('已保存')
    editDramaSceneVisible.value = false
    loadDrama()
  } catch (e) { ElMessage.error(e.message || '保存失败') }
  finally { editDramaSceneSaving.value = false }
}
async function uploadDramaSceneImg(event) {
  const file = event.target?.files?.[0]
  if (event.target) event.target.value = ''
  const form = editDramaSceneForm.value
  if (!file || !form?.id) return
  form.imgUploading = true
  try {
    const res = await uploadAPI.uploadImage(file, { dramaId })
    const data = res?.data ?? res
    const url = data?.url || data?.path || data?.local_path
    if (!url) { ElMessage.error('上传未返回地址'); return }
    form.image_url = url
    form.local_path = data?.local_path ?? null
    await sceneAPI.update(form.id, { image_url: url, local_path: data?.local_path ?? null })
    loadDrama()
    ElMessage.success('图片已更新')
  } catch (e) { ElMessage.error(e.message || '上传失败') }
  finally { form.imgUploading = false }
}
async function generateDramaSceneImg() {
  const form = editDramaSceneForm.value
  if (!form?.id) return
  const prompt = [form.location, form.time, form.description].filter(Boolean).join(', ')
  if (!prompt) { ElMessage.warning('请先填写地点或描述'); return }
  form.imgGenerating = true
  try {
    const res = await sceneAPI.generateImage({ scene_id: form.id, drama_id: dramaId, prompt })
    const data = res?.data ?? res
    const taskId = data?.task_id
    if (!taskId) throw new Error('未返回任务ID')
    const task = await monitorTask(taskId, taskAPI.get, { maxAttempts: 300, interval: 1500, signal: viewRequests.signal })
    if (task.status === 'stopped') return
    if (task.status !== 'completed') throw new Error(task.error)
    form.image_url = task.result?.image_url || ''
    form.local_path = task.result?.local_path ?? null
    loadDrama()
    ElMessage.success('AI 图片已生成')
  } catch (e) { ElMessage.error(e.message || '生成失败') }
  finally { form.imgGenerating = false }
}

function openEditDramaProp(item) {
  editDramaPropForm.value = {
    requestConfig: captureProjectEdit('props', item.id),
    id: item.id, name: item.name ?? '', type: item.type ?? '',
    description: item.description ?? '', prompt: item.prompt ?? '',
    image_url: item.image_url ?? '', local_path: item.local_path ?? null,
    imgUploading: false, imgGenerating: false
  }
  editDramaPropVisible.value = true
}
async function saveDramaProp() {
  if (!editDramaPropForm.value?.id) return
  editDramaPropSaving.value = true
  try {
    await propAPI.update(editDramaPropForm.value.id, {
      name: editDramaPropForm.value.name,
      type: editDramaPropForm.value.type || null,
      description: editDramaPropForm.value.description || null,
      prompt: editDramaPropForm.value.prompt || null,
    }, editDramaPropForm.value.requestConfig)
    ElMessage.success('已保存')
    editDramaPropVisible.value = false
    loadDrama()
  } catch (e) { ElMessage.error(e.message || '保存失败') }
  finally { editDramaPropSaving.value = false }
}
async function uploadDramaPropImg(event) {
  const file = event.target?.files?.[0]
  if (event.target) event.target.value = ''
  const form = editDramaPropForm.value
  if (!file || !form?.id) return
  form.imgUploading = true
  try {
    const res = await uploadAPI.uploadImage(file, { dramaId })
    const data = res?.data ?? res
    const url = data?.url || data?.path || data?.local_path
    if (!url) { ElMessage.error('上传未返回地址'); return }
    form.image_url = url
    form.local_path = data?.local_path ?? null
    await propAPI.update(form.id, { image_url: url, local_path: data?.local_path ?? null })
    loadDrama()
    ElMessage.success('图片已更新')
  } catch (e) { ElMessage.error(e.message || '上传失败') }
  finally { form.imgUploading = false }
}
async function generateDramaPropImg() {
  const form = editDramaPropForm.value
  if (!form?.id || form.imgGenerating) return
  form.imgGenerating = true
  try {
    const res = await propAPI.generateImage(form.id, null, null)
    const data = res?.data ?? res
    const taskId = data?.task_id
    if (!taskId) throw new Error('未返回任务ID')
    const task = await monitorTask(taskId, taskAPI.get, { maxAttempts: 300, interval: 1500, signal: viewRequests.signal })
    if (task.status === 'stopped') return
    if (task.status !== 'completed') throw new Error(task.error)
    form.image_url = task.result?.image_url || ''
    form.local_path = task.result?.local_path ?? null
    loadDrama()
    ElMessage.success('AI 图片已生成')
  } catch (e) { ElMessage.error(e.message || '生成失败') }
  finally { form.imgGenerating = false }
}

const loading = ref(false)
const loadError = ref('')
const viewRequests = new AbortController()
let recoverInitialRead = false
let loadVersion = 0
const drama = ref(null)
const episodes = ref([])
const nextEpisodeNumber = computed(() => (
  episodes.value.length > 0
    ? Math.max(...episodes.value.map((e) => Number(e.episode_number) || 0), 0) + 1
    : 1
))

const infoForm = reactive({ title: '', description: '', genre: '', style: '', aspect_ratio: '16:9' })

function assetImageUrl(item) {
  if (!item) return ''
  const lp = item.local_path && String(item.local_path).trim()
  if (lp) return '/static/' + lp.replace(/^\//, '')
  return item.image_url || ''
}

async function assignEpisode(id, userId) {
  try { await request.put(`/dramas/${dramaId}/collaboration/episodes/${id}/assignee`, { user_id: userId || null }); await loadDrama() } catch(error) { ElMessage.error(error.message) }
}
async function loadDrama() {
  const version = ++loadVersion
  recoverInitialRead = false
  loadError.value = ''
  loading.value = !drama.value
  try {
    const d = await dramaAPI.get(dramaId, { timeout: 15000, errorHandledLocally: true, signal: viewRequests.signal })
    if (version !== loadVersion) return
    void backfillDramaStylePromptMetadataIfNeeded(dramaAPI, dramaId, d)
    drama.value = d
    episodes.value = d.episodes || []
    infoForm.title = d.title || ''
    infoForm.description = d.description || ''
    infoForm.genre = d.genre || ''
    infoForm.style = d.style || ''
    infoForm.aspect_ratio = d.metadata?.aspect_ratio || '16:9'
  } catch (e) {
    if (version !== loadVersion) return
    loadError.value = e.message || '项目加载失败'
    recoverInitialRead = !drama.value && isTransient(e)
    if (drama.value && !isTransient(e)) ElMessage.error(loadError.value)
  } finally {
    if (version === loadVersion) loading.value = false
  }
}

let infoSaveTimer = null
function saveInfo() {
  if (infoSaveTimer) clearTimeout(infoSaveTimer)
  infoSaveTimer = setTimeout(async () => {
    try {
      await dramaAPI.update(dramaId, { title: infoForm.title, description: infoForm.description })
      await dramaAPI.saveOutline(dramaId, {
        genre: infoForm.genre || undefined,
        style: infoForm.style || undefined,
        metadata: {
          ...stylePromptMetadataForSave(infoForm.style),
          aspect_ratio: infoForm.aspect_ratio || '16:9',
        },
      })
    } catch (e) {
      console.error('saveInfo failed', e)
    }
  }, 600)
}

function goCreate() {
  router.push(`/film/${dramaId}`)
}

function goCanvasMode() {
  router.push(`/film/${dramaId}/canvas`)
}

function goEpisode(epId) {
  router.push(`/film/${dramaId}?episode=${epId}`)
}

function epStatusLabel(status) {
  const map = { draft: '草稿', processing: '生成中', completed: '已完成', failed: '失败' }
  return map[status] || status
}

async function onBatchImportEpisodes(importedEpisodes) {
  await dramaAPI.appendEpisodes(dramaId, importedEpisodes)
  await loadDrama()
}

const addingEpisode = ref(false)
const deletingEpisodeId = ref(null)

async function onDeleteEpisode(ep) {
  const label = `第 ${ep.episode_number ?? '?'} 集「${ep.title || '未命名'}」`
  try {
    await ElMessageBox.confirm(`确定删除 ${label}？此操作不可恢复。`, '删除确认', {
      type: 'warning', confirmButtonText: '删除', cancelButtonText: '取消'
    })
  } catch { return }
  deletingEpisodeId.value = ep.id
  try {
    await dramaAPI.deleteEpisode(dramaId, ep)
    ElMessage.success(`${label} 已删除`)
    await loadDrama()
  } catch (e) {
    ElMessage.error(e.message || '删除失败')
  } finally {
    deletingEpisodeId.value = null
  }
}

async function onAddEpisode() {
  addingEpisode.value = true
  try {
    const result = await dramaAPI.appendEpisodes(dramaId, [{ script_content: '' }])
    const nextNum = result.episodes[0].episode_number
    await loadDrama()
    ElMessage.success('已添加第' + nextNum + '集')
  } catch (e) {
    ElMessage.error(e.message || '添加失败')
  } finally {
    addingEpisode.value = false
  }
}

// ---------- 资源库 Tab ----------
const resourceTabs = ['char', 'scene', 'prop', 'media']
const workspaceTab = computed(() => ['resources', 'results', 'viral', 'info'].includes(route.query.tab) ? route.query.tab : 'episodes')
const activeResTab = computed(() => resourceTabs.includes(route.query.resource) ? route.query.resource : 'char')
function selectWorkspaceTab(tab) {
  const query = { ...route.query, tab: tab === 'episodes' ? undefined : tab }
  router.replace({ query, hash: route.hash })
}
const resourceKeyword = ref('')
const resourceKinds = { char: 'character', scene: 'scene', prop: 'prop' }
const resourceLabel = computed(() => ({ char: '角色', scene: '场景', prop: '道具' })[activeResTab.value] || '')
const projectResources = computed(() => {
  const rows = ({ char: drama.value?.characters, scene: drama.value?.scenes, prop: drama.value?.props })[activeResTab.value] || []
  const keyword = resourceKeyword.value.trim().toLowerCase()
  return keyword ? rows.filter(row => [row.name, row.location, row.time, row.description, row.prompt].some(value => String(value || '').toLowerCase().includes(keyword))) : rows
})
function selectResourceTab(tab) {
  resourceKeyword.value = ''
  router.replace({ query: { ...route.query, tab: 'resources', resource: tab }, hash: route.hash })
}
function openResourceEditor(item) {
  if (drama.value?.permissions?.can_edit === false) return
  const open = { char: openEditDramaChar, scene: openEditDramaScene, prop: openEditDramaProp }[activeResTab.value]
  open?.(item)
}
const previewUrl = ref(null)
function openPreview(url) { if (url) previewUrl.value = url }

// ---------- 从素材库导入 ----------
const importVisible = ref(false)
const importType = ref('char') // 'char' | 'scene' | 'prop'
const importList = ref([])
const importLoading = ref(false)
const importError = ref('')
const importPage = ref(1)
const importPageSize = ref(20)
const importTotal = ref(0)
const importKw = ref('')
const importing = ref(false)
const importSelection = ref([])
let importKwTimer = null

function openImport(type) {
  importType.value = type
  importSelection.value = []
  importKw.value = ''
  importPage.value = 1
  importVisible.value = true
}

async function loadImportList() {
  importLoading.value = true
  importError.value = ''
  try {
    const api = importType.value === 'char' ? characterLibraryAPI
      : importType.value === 'scene' ? sceneLibraryAPI : propLibraryAPI
    const res = await api.list({ page: importPage.value, page_size: importPageSize.value, keyword: importKw.value || undefined, global: 1 })
    importList.value = res?.items ?? []
    importTotal.value = res?.pagination?.total ?? 0
  } catch (error) { importList.value = []; importError.value = error.message || '素材库加载失败，请重试' } finally { importLoading.value = false }
}

function onImportKwInput() {
  if (importKwTimer) clearTimeout(importKwTimer)
  importKwTimer = setTimeout(() => { importPage.value = 1; loadImportList() }, 300)
}

function resourceExists(item) {
  const rows = importType.value === 'char' ? drama.value?.characters : importType.value === 'scene' ? drama.value?.scenes : drama.value?.props
  const name = importType.value === 'scene' ? item.location : item.name
  return (rows || []).some(row => (importType.value === 'scene' ? row.location : row.name) === name)
}

function importSelected(item) { return importSelection.value.some(row => row.id === item.id) }
function toggleImport(item) {
  if (importing.value || resourceExists(item) || drama.value?.permissions?.can_edit === false) return
  importSelection.value = importSelected(item) ? importSelection.value.filter(row => row.id !== item.id) : [...importSelection.value, item]
}
async function importSelectedResources() {
  if (importing.value || !importSelection.value.length || drama.value?.permissions?.can_edit === false) return
  importing.value = true
  let imported = 0
  try {
    for (const item of [...importSelection.value]) {
      await dramaAPI.importResource(dramaId, { type: resourceKinds[importType.value], library_id: item.id })
      importSelection.value = importSelection.value.filter(row => row.id !== item.id)
      imported++
      await loadDrama()
    }
    importVisible.value = false
    ElMessage.success(`已导入 ${imported} 项制作资源`)
  } catch (error) {
    ElMessage.error(`${imported ? `已导入 ${imported} 项。` : ''}${error.message || '导入失败'}，其余选择已保留`)
  } finally {
    importing.value = false
  }
}

let importBatchTimer = null
function recoverDetail() {
  // A loaded form may contain unsaved changes. Only retry a failed first read.
  if (recoverInitialRead && !drama.value) void loadDrama()
}
onMounted(() => {
  window.addEventListener('lmd:network-restored', recoverDetail)
  loadDrama()
  if (route.query.importBatch) {
    importBatchTimer = setTimeout(() => {
      episodeBatchImportDialogRef.value?.openDialog?.()
    }, 0)
  }
})
onBeforeUnmount(() => {
  loadVersion++
  viewRequests.abort()
  window.removeEventListener('lmd:network-restored', recoverDetail)
  clearTimeout(importBatchTimer)
  clearTimeout(infoSaveTimer)
  clearTimeout(importKwTimer)
})
</script>

<style scoped>
.drama-detail {
  --project-padding: clamp(16px, 1.8vw, 24px);
  min-height: 100vh;
  min-height: 100dvh;
  background: var(--bg-page);
  color: var(--text-primary);
  font-size: var(--ui-body);
}
.header {
  position: relative;
  z-index: var(--ui-z-header);
  background: var(--bg-surface);
  border-bottom: 1px solid var(--border-subtle);
}
.header-inner, .main {
  box-sizing: border-box;
  width: calc(100% - 2 * var(--ui-page-gutter));
  max-width: 1340px;
  margin-inline: auto;
}
.header-inner, .header-actions, .episode-list-actions, .section-header {
  display: flex;
  align-items: center;
  gap: 12px;
}
.header-inner { min-height: calc(var(--ui-header-height) - 1px); padding-block: 9px; }
.logo { display: flex; align-items: center; flex: none; margin: 0; cursor: pointer; line-height: 1.4; }
.richi-brand-mark img { width: 100%; }
.project-brand-title { font-size: 15px; font-weight: 650; }
.logo-sub { font-size: 12px; font-weight: 400; }
.breadcrumb-sep { color: var(--text-muted); user-select: none; }
.page-title {
  min-width: 0;
  max-width: 18rem;
  overflow: hidden;
  font-size: var(--ui-body);
  white-space: nowrap;
  text-overflow: ellipsis;
}
.btn-back-list, .header-actions { flex: none; }
.header-actions, .episode-list-actions { margin-left: auto; gap: 10px; }
.header-inner .el-button, .episode-list-actions :deep(.el-button) {
  min-height: var(--ui-control-height);
  height: auto;
  padding: 8px 14px;
  font-size: var(--ui-body);
}
.header-actions .el-button + .el-button { margin-left: 0; }
.header-inner :deep(.el-icon), .episode-list-actions :deep(.el-icon) { margin-right: 5px; }
.main { padding-block: clamp(22px, 2.3vw, 32px) 48px; }
.project-summary { margin-bottom: 16px; }
.project-title-row, .project-synopsis { display: flex; align-items: center; gap: 14px; }
.project-summary h2 {
  margin: 0;
  font-size: var(--ui-page-title);
  font-weight: 650;
  line-height: 1.4;
  overflow-wrap: anywhere;
}
.project-episode-count {
  flex: none;
  padding: 3px 9px;
  border: 1px solid var(--border-color);
  border-radius: var(--ui-radius-control);
  color: var(--text-regular);
  font-size: var(--ui-caption);
}
.project-synopsis { align-items: flex-start; margin-top: 10px; gap: 20px; }
.project-summary p {
  display: -webkit-box;
  flex: 1;
  margin: 0;
  color: var(--text-muted);
  line-height: 1.75;
  overflow-wrap: anywhere;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}
.synopsis-toggle {
  flex: none;
  min-height: 26px;
  padding: 0;
  border: 0;
  background: none;
  color: var(--accent);
  font: inherit;
  cursor: pointer;
}
.synopsis-toggle:hover { text-decoration: underline; }
.full-synopsis { margin: 0; white-space: pre-wrap; overflow-wrap: anywhere; line-height: 1.85; color: var(--text-primary); }
.project-workspace-tabs {
  display: flex;
  gap: clamp(16px, 2.2vw, 36px);
  border-bottom: 1px solid var(--border-subtle);
}
.project-workspace-tabs button {
  position: relative;
  padding: 12px 4px;
  border: 0;
  background: transparent;
  color: var(--text-muted);
  font: inherit;
  font-size: 15px;
  cursor: pointer;
  white-space: nowrap;
}
.project-workspace-tabs button::after {
  content: '';
  position: absolute;
  inset: auto 0 -1px;
  height: 2px;
  background: var(--accent);
  transform: scaleX(0);
  transition: transform var(--ui-motion-fast) var(--ui-ease-out);
}
.project-workspace-tabs button:is(:hover, .active) { color: var(--text-primary); }
.project-workspace-tabs button.active { font-weight: 600; }
.project-workspace-tabs button.active::after { transform: scaleX(1); }
.project-workspace-tabs button:focus-visible, .synopsis-toggle:focus-visible,
.episode-actions button:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }

.section.card {
  padding: var(--project-padding);
  border: 1px solid var(--border-subtle);
  border-radius: var(--ui-radius-panel);
  background: var(--bg-surface);
}
.main > .section.card { margin-top: 20px; }
.section-header { flex-wrap: wrap; padding-bottom: 16px; border-bottom: 1px solid var(--border-subtle); }
.section-title { margin: 0; color: var(--text-primary); font-size: var(--ui-section-title); font-weight: 600; }
.section-count { color: var(--text-muted); font-size: var(--ui-caption); }
.empty-tip { padding: 36px 0; color: var(--text-muted); text-align: center; }
.project-settings-layout {
  display: grid;
  grid-template-columns: minmax(0, 1.5fr) minmax(340px, 1fr);
  align-items: start;
  gap: 20px;
  margin-top: 20px;
}
.project-settings-layout .section { min-width: 0; }
.info-form { max-width: 100%; margin-top: 16px; }
.info-form :deep(.el-form-item__label) { margin-bottom: 8px; font-size: var(--ui-body); font-weight: 500; }
.info-form :deep(.el-row > .el-col:last-child .el-form-item) { margin-bottom: 0; }
.project-settings-layout :deep(.members-heading h2) { margin: 0; }
.project-settings-layout :deep(.project-members > p) { margin: 16px 0; font-size: var(--ui-caption); }

.episode-card {
  display: grid;
  grid-template-columns: 4.25rem minmax(0, 1fr) minmax(9rem, 14%) 7.5rem 6rem;
  align-items: center;
  gap: 6px clamp(12px, 1.5vw, 24px);
  min-height: 96px;
  padding: 14px 10px;
  cursor: pointer;
  transition: background-color var(--ui-motion-fast) var(--ui-ease-standard);
}
.episode-card + .episode-card { border-top: 1px solid var(--border-subtle); }
.episode-card:is(:hover, :focus-within) { background: var(--bg-raised); }
.episode-card-header { grid-column: 1; grid-row: 1 / 3; font-variant-numeric: tabular-nums; }
.episode-title { grid-column: 2; grid-row: 1; align-self: end; font-size: 1rem; font-weight: 600; overflow-wrap: anywhere; }
.episode-preview {
  grid-column: 2;
  grid-row: 2;
  align-self: start;
  display: -webkit-box;
  color: var(--text-muted);
  overflow-wrap: anywhere;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
  overflow: hidden;
}
.episode-assignee { grid-column: 3; grid-row: 1 / 3; min-width: 0; }
.episode-assignee :deep(.el-select__wrapper) { min-height: 34px; font-size: var(--ui-caption); }
.episode-stats {
  grid-column: 4;
  grid-row: 1 / 3;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  color: var(--text-muted);
  font-size: var(--ui-caption);
  font-variant-numeric: tabular-nums;
}
.ep-stat-num { color: var(--text-primary); font-weight: 600; }
.ep-stat--status { padding: 2px 8px; border-radius: 6px; color: var(--text-regular); background: var(--bg-hover); overflow-wrap: anywhere; }
.ep-status--processing { background: var(--status-warning-bg); color: var(--status-warning); }
.ep-status--completed { background: var(--status-success-bg); color: var(--status-success); }
.ep-status--failed { background: var(--status-danger-bg); color: var(--status-danger); }
.episode-actions {
  grid-column: 5;
  grid-row: 1 / 3;
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 4px;
}
.episode-actions button {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  min-height: 32px;
  padding: 4px 6px;
  border: 0;
  border-radius: var(--ui-radius-control);
  background: transparent;
  font: inherit;
  cursor: pointer;
}
.episode-actions .episode-enter { color: var(--accent); font-weight: 600; }
.episode-enter:hover { background: var(--bg-active); }
.episode-actions .episode-delete { color: var(--status-danger); font-size: var(--ui-caption); }
.episode-delete:hover:not(:disabled) { background: var(--status-danger-bg); }
.episode-delete:disabled { opacity: .45; cursor: not-allowed; }

/* 资源库 */
.library-toolbar { margin-bottom: 12px; display: flex; align-items: center; gap: 10px; }
.import-tip { font-size: 0.8rem; color: #71717a; }
.import-list { max-height: 480px; }
.library-list { min-height: 120px; display: flex; flex-direction: column; gap: 10px; max-height: 400px; overflow-y: auto; }
.library-item { display: flex; gap: 12px; padding: 10px; background: #1c1c1e; border: 1px solid #27272a; border-radius: 8px; }
.library-item-cover { width: 72px; height: 72px; flex-shrink: 0; border-radius: 6px; overflow: hidden; background: var(--bg-inner); display: flex; align-items: center; justify-content: center; cursor: pointer; }
.library-item-cover img { width: 100%; height: 100%; object-fit: cover; }
.library-placeholder { font-size: 0.8rem; color: #71717a; }
.library-item-info { flex: 1; min-width: 0; }
.library-item-name { font-weight: 500; color: #fafafa; margin-bottom: 4px; }
.library-item-desc { font-size: 0.85rem; color: #a1a1aa; margin-bottom: 8px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.library-item-actions { display: flex; gap: 8px; }
.library-empty { text-align: center; color: #71717a; padding: 40px 20px; }
.library-pagination { margin-top: 12px; display: flex; justify-content: center; }

/* ——— 编辑器风格 Tab 栏 ——— */
.res-section { padding-bottom: 0 !important; }
.res-tabbar {
  display: flex;
  align-items: center;
  gap: 0;
  border-bottom: 1px solid var(--border-color, #27272a);
  padding: 0 4px;
  overflow-x: auto;
  scrollbar-width: none;
  margin: -4px -20px 0;
  padding-left: 20px;
}
.res-tabbar::-webkit-scrollbar { display: none; }
.res-tab {
  position: relative;
  display: inline-flex;
  align-items: center;
  padding: 9px 16px 8px;
  font-size: 13px;
  color: var(--text-secondary, #a1a1aa);
  background: transparent;
  border: none;
  cursor: pointer;
  white-space: nowrap;
  transition: color 0.15s, background 0.15s;
  flex-shrink: 0;
  outline: none;
}
.res-tab::after {
  content: '';
  position: absolute;
  bottom: -1px;
  left: 0;
  right: 0;
  height: 2px;
  border-radius: 2px 2px 0 0;
  background: transparent;
  transition: background 0.15s;
}
.res-tab:hover { color: var(--text-primary); background: var(--bg-inner, rgba(255,255,255,0.04)); }
.res-tab:focus-visible { outline: 2px solid var(--accent); outline-offset: -3px; }
.resource-source { display: inline-block; align-self: flex-start; margin-bottom: 6px; padding: 2px 6px; border-radius: 4px; background: var(--bg-hover); color: var(--text-muted); font-size: 11px; }
.resource-error { display: flex; flex-wrap: wrap; align-items: center; gap: 12px; padding: 12px 0; color: var(--el-color-danger); }
.resource-toolbar { display:flex; align-items:center; flex-wrap:wrap; gap:12px; margin-top:20px; }
.resource-toolbar > .el-input { width:240px; max-width:100%; }
.resource-toolbar > .el-button { margin-left:auto; }
.res-section .drama-res-list { padding-top: 20px; }
.res-section .library-toolbar { margin-top: 18px; padding-top: 18px; border-top: 1px solid var(--border-subtle); flex-wrap: wrap; }
.res-section .library-pagination { max-width: 100%; }
.res-section .library-pagination :deep(.el-pagination) { flex-wrap: wrap; justify-content: center; gap: 4px; }
/* 资源库激活 */
.res-tab--lib.active { color: #60a5fa; font-size: 14px; font-weight: 600; }
.res-tab--lib.active::after { background: #60a5fa; }
/* 制作资源激活 */
.res-tab--drama.active { color: #a78bfa; font-size: 14px; font-weight: 600; }
.res-tab--drama.active::after { background: #a78bfa; }

/* 本剧制作资源列表 */
.drama-res-list { display: flex; flex-wrap: wrap; gap: 12px; padding: 4px 0 8px; }
.drama-res-item { display: flex; gap: 12px; width: calc(50% - 6px); background: var(--bg-inner, #1c1c1e); border: 1px solid var(--border-color, #27272a); border-radius: 8px; padding: 10px; box-sizing: border-box; }
.drama-res-cover { width: 72px; height: 72px; border-radius: 6px; overflow: hidden; flex-shrink: 0; cursor: zoom-in; background: var(--bg-page, #0f0f12); display: flex; align-items: center; justify-content: center; }
.drama-res-cover img { width: 100%; height: 100%; object-fit: cover; }
.drama-res-info { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 4px; }
.drama-res-name { font-size: 14px; font-weight: 600; color: var(--text-primary); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.drama-res-meta { display: flex; gap: 4px; flex-wrap: wrap; }
.drama-res-desc { font-size: 12px; color: var(--text-secondary, #a1a1aa); line-height: 1.4; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
.drama-res-actions { margin-top: 6px; }

/* 编辑弹框内图片区 */
.lib-img-editor { display: flex; align-items: center; gap: 14px; }
.lib-img-thumb { width: 88px; height: 88px; border-radius: 8px; overflow: hidden; cursor: zoom-in; background: var(--bg-inner, #1c1c1e); border: 1px solid var(--border-color, #27272a); display: flex; align-items: center; justify-content: center; flex-shrink: 0; }
.lib-img-thumb img { width: 100%; height: 100%; object-fit: cover; }
.lib-img-empty { color: var(--text-faint, #52525b); font-size: 26px; }
.lib-img-btns { display: flex; flex-direction: column; gap: 8px; }

/* 图片预览 */
.image-preview-overlay { position: fixed; inset: 0; background: rgba(0,0,0,.85); display: flex; align-items: center; justify-content: center; z-index: 9999; cursor: zoom-out; }
.image-preview-img { max-width: 90vw; max-height: 90vh; border-radius: 8px; object-fit: contain; }

.import-tip, .library-placeholder, .library-empty, .library-item-desc { color: var(--text-muted); }
.library-item-name { color: var(--text-primary); }
.library-item, .drama-res-item { border-color: var(--border-subtle); border-radius: 10px; background: var(--bg-raised); }
.res-tabbar { border-color: var(--border-subtle); }
.res-tab { color: var(--text-muted); padding: 12px 16px; font-size: var(--ui-body); }
.res-tab:hover { color: var(--text-primary); background: var(--bg-raised); }
.res-tab--lib.active { color: var(--accent); }
.res-tab--lib.active::after { background: var(--accent); }
.resources-workspace .drama-res-list { display:grid; grid-template-columns:repeat(auto-fill,minmax(min(100%,300px),1fr)); }
.resources-workspace .drama-res-item { width:auto; min-width:0; box-sizing:border-box; }
.resources-workspace .res-section .library-list { display:grid; grid-template-columns:repeat(auto-fill,minmax(min(100%,300px),1fr)); max-height:none; overflow:visible; }
.resources-workspace .res-section .library-empty { grid-column:1/-1; }
.resources-workspace .res-tabbar { margin-inline:0; padding-inline:0; }
.drama-res-item:focus-visible, .import-choice:focus-visible { outline: 2px solid var(--accent); outline-offset: 3px; }
.drama-res-item[role="button"] { cursor:pointer; }
.drama-res-item[aria-disabled="true"] { cursor:default; }
.drama-res-item[role="button"]:hover { border-color:var(--accent); }
.import-choice { cursor:pointer; }
.import-list { max-height:min(42dvh,420px); overflow-y:auto; }
.import-choice.selected { border-color:var(--accent); background:color-mix(in srgb,var(--accent) 12%,var(--bg-surface)); }
.import-choice.unavailable { opacity:.55; cursor:default; }
.import-check { display:grid; place-items:center; flex-shrink:0; width:20px; height:20px; border:1px solid var(--border-subtle); border-radius:5px; color:white; }
.selected .import-check { background:var(--accent); border-color:var(--accent); }
.import-existing { color:var(--text-muted); }
.import-selection-count { margin-right:16px; font-size:13px; color:var(--text-muted); }

@media (max-width: 1000px) {
  .richi-brand-copy, .breadcrumb-sep { display: none; }
  .header-inner { gap: 8px; }
  .project-settings-layout { grid-template-columns: minmax(0, 1fr); }
  .episode-card { grid-template-columns: 3.75rem minmax(0, 1fr) 8.5rem 6.5rem 6rem; padding-inline: 0; }
}
@media (max-width: 800px) {
  .header-inner, .main { width: calc(100% - 24px); }
  .header-inner { min-height: 54px; }
  .richi-brand-mark { width: 30px; height: 30px; flex-basis: 30px; }
  .header-actions :deep(.account-balance) { display: none; }
  .project-synopsis { display: block; }
  .synopsis-toggle { margin-top: 6px; }
  .episode-card { grid-template-columns: 3.75rem minmax(0, 1fr) 6rem; gap: 8px; }
  .episode-assignee { grid-column: 2; grid-row: 3; width: min(100%, 12rem); }
  .episode-stats { grid-column: 2; grid-row: 4; }
  .episode-actions { grid-column: 3; grid-row: 1 / 5; }
  .info-form :deep(.el-col) { width: 100%; max-width: 100%; flex: 0 0 100%; }
}
@media (max-width: 560px) {
  .btn-back-list { display: none; }
  .header-actions { gap: 6px; }
  .header-actions .el-button { padding-inline: 8px; font-size: var(--ui-caption); }
  .project-summary h2 { font-size: 1.5rem; }
  .project-workspace-tabs { justify-content: space-between; gap: 6px; }
  .project-workspace-tabs button { padding-inline: 0; font-size: var(--ui-caption); }
  .episode-list-actions { flex: 1 0 100%; flex-wrap: wrap; margin: 0; }
  .episode-list-actions :deep(.el-button) { padding-inline: 10px; font-size: var(--ui-caption); }
  .episode-card { grid-template-columns: minmax(0, 1fr) auto; gap: 8px 12px; }
  .episode-card-header { grid-column: 1; grid-row: 1; }
  .episode-title { grid-column: 1 / -1; grid-row: 2; }
  .episode-preview { grid-column: 1 / -1; grid-row: 3; }
  .episode-stats { grid-column: 2; grid-row: 1; justify-self: end; }
  .episode-assignee { grid-column: 1; grid-row: 4; }
  .episode-actions { grid-column: 2; grid-row: 4; flex-direction: row; }
  .episode-actions button { font-size: var(--ui-caption); padding-inline: 4px; }
  .res-tabbar { justify-content: space-between; }
  .res-tab { padding-inline: 6px; }
  .resource-toolbar > .el-input { width: 100%; }
}
@media (max-width: 380px) {
  .header-actions .el-icon { display: none; }
  .episode-assignee { grid-column: 1 / -1; grid-row: 4; }
  .episode-actions { grid-column: 1 / -1; grid-row: 5; justify-self: end; }
}

</style>
