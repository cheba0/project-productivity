import {useEffect, useRef, useState} from 'react'
import {SprintPicker} from '../../../shared/ui/SprintPicker'
import {ProjectTaskHoursChart} from './ProjectTaskHoursChart'
import { Link, useParams } from 'react-router'
import { useProjectSyncStore } from '../../../store/projectSyncStore'
import { PlanningQualityCard } from './PlanningQualityCard'
import { StudentWorkloadTable } from './StudentWorkloadTable'
import { createPortal } from 'react-dom'
import { useProjectHeaderStore } from '../../../store/projectHeaderStore'
import {redmineIssueUrl} from '../../../entities/project/lib/redmineIssueUrl'
import {
  getProject,
  getProjectDashboard,
  getProjectSprints,
  getProjectSyncStatus,
  type ProjectDashboard,
  type ProjectDto,
  type ProjectSprint,
} from '../../../entities/project'

import styles from './ProjectPage.module.css'

function dateOnly(date: Date): string {
  const year = date.getFullYear()
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')

  return `${year}-${month}-${day}`
}

function formatDate(value: string): string {
  return new Intl.DateTimeFormat('ru-RU').format(
    new Date(value.includes('T') ? value : `${value}T00:00:00`),
  )
}

function activityText(value: string | null, now: number): string {
  if (!value) return 'Нет данных'

  const timestamp = Date.parse(value)
  if (!Number.isFinite(timestamp)) return 'Нет данных'

  const hours = Math.max(
    0,
    Math.floor((now - timestamp) / 3_600_000),
  )

  if (hours < 1) return 'Менее часа назад'
  if (hours < 24) return `${hours} ч назад`

  return `${Math.floor(hours / 24)} дн. назад`
}

function deadlineText(days: number): string {
  if (days < 0) {
    return `Просрочено на ${Math.abs(days)} дн.`
  }

  if (days === 0) return 'Сегодня'
  if (days === 1) return 'Завтра'

  return `Через ${days} дн.`
}

function projectStatusColor(status: string): string {
  switch (status) {
    case 'working':
      return 'green'
    case 'partial':
      return 'yellow'
    case 'delayed':
      return 'orange'
    case 'idle':
      return 'red'
    default:
      return 'gray'
  }
}

function calendarDay(value: string): number {
  return Date.parse(`${value}T00:00:00Z`)
}

function projectTimeline(
  start: string | null,
  end: string | null,
  today: string,
) {
  if (!start || !end) return null

  const first = calendarDay(start)
  const last = calendarDay(end)
  const current = calendarDay(today)

  if (
    !Number.isFinite(first) ||
    !Number.isFinite(last) ||
    !Number.isFinite(current) ||
    last < first
  ) {
    return null
  }

  const daysRemaining = Math.round(
    (last - current) / 86_400_000,
  )

  const percent =
    first === last
      ? current >= last ? 100 : 0
      : Math.min(
          100,
          Math.max(0, ((current - first) / (last - first)) * 100),
        )

  return {
    percent,
    label:
      current < first
        ? `До начала ${Math.round((first - current) / 86_400_000)} дн.`
        : daysRemaining > 0
          ? `Осталось ${daysRemaining} дн.`
          : daysRemaining === 0
            ? 'Срок заканчивается сегодня'
            : `Срок истёк ${Math.abs(daysRemaining)} дн. назад`,
  }
}

function safeExternalUrl(value: string | null): string | null {
  if (!value) return null

  try {
    const url = new URL(value)

    return url.protocol === 'https:' || url.protocol === 'http:'
      ? url.href
      : null
  } catch {
    return null
  }
}

export function ProjectPage() {
  const { projectId } = useParams()

  return projectId ? (
    <ProjectDashboardPage key={projectId} projectId={projectId} />
  ) : (
    <p role="alert">Не указан идентификатор проекта.</p>
  )
}

interface PeriodResult {
  period: string
  dashboard: ProjectDashboard
  notice: string | null
}

function ProjectDashboardPage({
  projectId,
}: {
  projectId: string
}) {
  const syncRevision = useProjectSyncStore((state) => state.revision)
  const [project, setProject] = useState<ProjectDto | null>(null)
  const cache = useRef(new Map<string, PeriodResult>())
  const [displayed, setDisplayed] = useState<PeriodResult | null>(null)
  const [showSpinner, setShowSpinner] = useState(false)
  const dashboard = displayed?.dashboard
  const displayedPeriod = displayed?.period
  const [now, setNow] = useState(() => Date.now())
  const [sprints, setSprints] = useState<ProjectSprint[]>([])
  const [period, setPeriod] = useState('all')
  const headerControlsElement = useProjectHeaderStore((state) => state.controlsElement)
  const [deadlinesScrolling, setDeadlinesScrolling] = useState(false)
  const deadlinesScrollTimer = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(() => {
    return () => {
      if (deadlinesScrollTimer.current !== null) clearTimeout(deadlinesScrollTimer.current)
    }
  }, [])

  function handleDeadlinesScroll() {
    setDeadlinesScrolling(true)

    if (deadlinesScrollTimer.current !== null) clearTimeout(deadlinesScrollTimer.current)

    deadlinesScrollTimer.current = setTimeout(() => {
      setDeadlinesScrolling(false)
    }, 800)
  }
  useEffect(() => {
    const timer = window.setInterval(() => {
      setNow(Date.now())
    }, 60_000)

    return () => window.clearInterval(timer)
  }, [])

  const [projectError, setProjectError] = useState<string | null>(null)
  const [dataError, setDataError] = useState<{period: string; message: string} | null>(null)
  const [reload, setReload] = useState(0)

  const generation = `${syncRevision}:${reload}`
  const [loadedGeneration, setLoadedGeneration] = useState<string | null>(null)

  useEffect(() => {
    const controller = new AbortController()
    cache.current.clear()

    Promise.all([
      getProject(projectId, controller.signal),
      getProjectSprints(projectId, controller.signal),
    ])
      .then(([projectData, sprintData]) => {
        if (controller.signal.aborted) return

        setProjectError(null)
        setShowSpinner(false)
        setLoadedGeneration(generation)
        setProject(projectData)
        setSprints(sprintData.items)

        setPeriod((current) => {
          if (current === 'all' || current === 'recent') return current
          return sprintData.items.some((sprint) => String(sprint.number) === current) ? current : 'all'
        })
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return
        setProjectError(error instanceof Error ? error.message : 'Не удалось загрузить проект.')
      })

    return () => controller.abort()
  }, [projectId, generation])

  useEffect(() => {
    if (loadedGeneration !== generation) return
    if (cache.current.has(period)) return

    const timer = window.setTimeout(() => setShowSpinner(true), 250)
    const controller = new AbortController()

    async function loadDashboard() {
      try {
        const syncStatus = await getProjectSyncStatus(
          projectId,
          controller.signal,
        )

        if (controller.signal.aborted) return

        const available = syncStatus.period

        if (!syncStatus.has_cached_data || !available) {
          throw new Error(
            'Данные проекта ещё не загружены. Нажмите «Обновить данные».',
          )
        }

        let requestedStart = available.start
        let requestedEnd = available.end

        if (period !== 'all') {
          const selectedSprint = sprints.find((sprint) => String(sprint.number) === period)

          if (!selectedSprint) throw new Error('Выбранный спринт не найден.')

          requestedStart = selectedSprint.start
          requestedEnd = selectedSprint.end
        }

        const start =
          requestedStart < available.start
            ? available.start
            : requestedStart

        const end =
          requestedEnd > available.end
            ? available.end
            : requestedEnd

        if (start > end) {
          throw new Error(
            'За выбранный период нет сохранённых данных.',
          )
        }

        const result = await getProjectDashboard(
          projectId,
          { start, end },
          controller.signal,
        )

        if (controller.signal.aborted) return

        const notice = start !== requestedStart || end !== requestedEnd
          ? `Данные доступны за часть выбранного периода: ${formatDate(start)} — ${formatDate(end)}.`
          : null

        const entry = {period, dashboard: result, notice}
        cache.current.set(period, entry)
        setDisplayed(entry)
        setDataError(null)
      } catch (reason: unknown) {
        if (controller.signal.aborted) return

        if (displayedPeriod && displayedPeriod !== period) setPeriod(displayedPeriod)
        setDataError({
          period,
          message: reason instanceof Error ? reason.message : 'Не удалось загрузить показатели проекта.',
        })
      } finally {
        window.clearTimeout(timer)
        if (!controller.signal.aborted) setShowSpinner(false)
      }
    }

    void loadDashboard()

    return () => {
      controller.abort()
      window.clearTimeout(timer)
    }
  }, [projectId, period, sprints, generation, loadedGeneration, displayedPeriod])

  function changePeriod(value: string) {
    if (value === period) return

    setShowSpinner(false)
    setDataError(null)
    const cached = cache.current.get(value)
    if (cached) setDisplayed(cached)
    setPeriod(value)
  }

  function refresh() {
    if (dataError && dataError.period !== period) {
      changePeriod(dataError.period)
      return
    }
    setDataError(null)
    setReload((value) => value + 1)
  }

  if (projectError) {
    return (
      <section>
        <Link to="/">← Проекты</Link>
        <p role="alert">{projectError}</p>
      </section>
    )
  }

  if (!project) {
    return <p role="status">Загрузка проекта…</p>
  }

  const sprintIndex = sprints.findIndex((sprint) => String(sprint.number) === displayedPeriod)
  const previousSprint = sprints[sprintIndex - 1]
  const today = dateOnly(new Date(now))
  const timeline = projectTimeline(
    project.start_date,
    project.deadline,
    today,
  )

  const externalLinks = [
    {
      label: 'GL',
      title: 'Открыть проект в GitLab',
      url: safeExternalUrl(project.gitlab_url),
    },
    {
      label: 'RM',
      title: 'Открыть проект в Redmine',
      url: safeExternalUrl(project.redmine_url),
    },
    {
      label: 'ВП',
      title: 'Открыть витрину проекта',
      url: safeExternalUrl(project.showcase_url),
    },
  ]

  const openTasks = dashboard?.tasks.filter((task) => !task.done) ?? []

  const overdueCount = openTasks.filter(
    (task) => task.due_date && task.due_date < today,
  ).length

  const deadlines = dashboard?.upcoming_deadlines
  const summary = dashboard?.summary

  function getAssigneeName(redmineId: number | null): string {
    if (redmineId === null) return 'Не назначен'

    const member = dashboard?.students.find((student) => student.redmine_user_id === redmineId)

    if (!member) return `Redmine #${redmineId}`

    return member.name?.trim() || member.email
  }

  return (
    <section className={styles.page}>
      {headerControlsElement && createPortal(
        <SprintPicker loading={Boolean(displayed) && showSpinner} value={period} sprints={sprints} onChange={changePeriod} />,
        headerControlsElement,
      )}
      <header className={styles.projectHeader}>
        <div className={styles.projectIdentity}>
          <h1>{project.name}</h1>

          <span className={styles.badge}>
            <span
              className={styles.statusDot}
              data-color={
                project.archived_at
                  ? 'gray'
                  : projectStatusColor(project.status)
              }
              aria-hidden="true"
            />

            {project.archived_at
              ? 'В архиве'
              : project.status_label}
          </span>
        </div>

        <div className={styles.timeline}>
          <p className={styles.dates}>
            <strong>Сроки:</strong>{' '}
            {project.start_date
              ? formatDate(project.start_date)
              : '—'}
            {' — '}
            {project.deadline
              ? formatDate(project.deadline)
              : '—'}
          </p>

          {timeline && (
            <>
              <progress
                className={styles.timelineProgress}
                max={100}
                value={timeline.percent}
                aria-label="Прошедшая часть срока проекта"
              />

              <span className={styles.timelineLabel}>
                {timeline.label}
              </span>
            </>
          )}
        </div>

        <nav
          className={styles.externalLinks}
          aria-label="Ресурсы проекта"
        >
          {externalLinks.map((item) =>
            item.url ? (
              <a
                key={item.label}
                className={styles.externalLink}
                href={item.url}
                target="_blank"
                rel="noopener noreferrer"
                aria-label={item.title}
                title={item.title}
              >
                {item.label}
              </a>
            ) : (
              <span
                key={item.label}
                className={styles.externalLinkDisabled}
                title={`${item.label}: ссылка не указана`}
                aria-label={`${item.label}: ссылка не указана`}
              >
                {item.label}
              </span>
            ),
          )}
        </nav>
      </header>

      {dataError && (
        <div className={styles.errorPanel} role="alert">
          <p>{dataError.message}</p>
          <button className="button" type="button" onClick={refresh}>
            Повторить
          </button>
        </div>
      )}
      {!dashboard && <p role="status">Загрузка показателей проекта…</p>}
      {dashboard && summary && (
        <>
          {displayed?.notice && (
            <p className={styles.notice} role="status">
              {displayed?.notice}
            </p>
          )}

          <div className={styles.overview}>
            <div className={styles.stats}>
              <article className={styles.stat}>
                <h2>Выполнено</h2>
                <strong>{summary.tasks_done} задач</strong>
                <p>
                  {summary.progress_percent === null
                    ? 'Нет данных о прогрессе'
                    : `${summary.progress_percent}% из ${summary.tasks_total} задач`}
                </p>
              </article>

              <article className={styles.stat}>
                <h2>В работе</h2>
                <strong>{summary.tasks_in_progress} задач</strong>
                <p>Просрочено: {overdueCount}</p>
              </article>

              <article className={styles.stat}>
                <h2>Активность · GitLab</h2>
                <strong>
                  {dashboard.sources.gitlab === 'not_configured'
                    ? 'Не подключён'
                    : activityText(summary.last_gitlab_activity, now)}
                </strong>
                <p>Коммитов за период: {summary.commits}</p>
              </article>

              <article className={styles.stat}>
                <h2>Активность · Redmine</h2>
                <strong>
                  {dashboard.sources.redmine === 'not_configured'
                    ? 'Не подключён'
                    : activityText(summary.last_redmine_activity, now)}
                </strong>
                <p>Фактические трудозатраты: {summary.actual_hours} ч</p>
              </article>
            </div>

            <section className={styles.deadlines}>
              <h2>Близкие дедлайны</h2>

              <div
                className={styles.deadlineBody}
                data-scrolling={deadlinesScrolling}
                onScroll={handleDeadlinesScroll}
                tabIndex={0}
                role="region"
                aria-label="Список ближайших дедлайнов"
              >
                {!deadlines ? (
                  <p className={styles.empty}>Backend не вернул данные о сроках.</p>
                ) : !deadlines.available ? (
                  <p className={styles.empty}>
                    {deadlines.reason === 'redmine_not_configured'
                      ? 'Подключите Redmine, чтобы видеть сроки задач.'
                      : deadlines.reason === 'no_due_dates_in_source'
                        ? 'Нет незавершённых задач с указанным сроком.'
                        : 'Данные о сроках пока недоступны.'}
                  </p>
                ) : deadlines.items.length === 0 ? (
                  <p className={styles.empty}>Просроченных задач и близких дедлайнов нет.</p>
                ) : (
                  <table className={styles.table}>
                    <thead>
                      <tr>
                        <th scope="col">Название задачи</th>
                        <th scope="col">Исполнитель</th>
                        <th scope="col">Срок</th>
                      </tr>
                    </thead>

                    <tbody>
                      {deadlines.items.map((task) => (
                        <tr key={task.id}>
                          <td>
                            {redmineIssueUrl(project.redmine_url, task.id) ? (
                              <a
                                href={redmineIssueUrl(project.redmine_url, task.id)!}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="text-inherit no-underline hover:text-[color:var(--theme-green,#169a37)] hover:underline"
                                aria-label={`Открыть задачу ${task.id} в Redmine в новой вкладке`}
                              >
                                #{task.id} {task.title || 'Без названия'}
                              </a>
                            ) : (
                              <>#{task.id} {task.title || 'Без названия'}</>
                            )}
                          </td>

                          <td>{getAssigneeName(task.assigned_to)}</td>

                          <td
                            className={task.overdue ? styles.overdue : styles.upcoming}
                            title={formatDate(task.due_date)}
                          >
                            {deadlineText(task.days_remaining)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}

                {deadlines?.available && deadlines.total_matching > deadlines.items.length && (
                  <p className={styles.deadlineNote}>
                    Показано {deadlines.items.length} из {deadlines.total_matching} задач.
                  </p>
                )}

                {deadlines && deadlines.open_tasks_without_due_date > 0 && (
                  <p className={styles.deadlineNote}>
                    Незавершённых задач без срока: {deadlines.open_tasks_without_due_date}.
                  </p>
                )}
              </div>
            </section>
          </div>
        </>
      )}
      <div className={styles.chartsRow}>
        <ProjectTaskHoursChart
          projectId={projectId}
          redmineUrl={project.redmine_url}
          sprints={sprints}
          today={today}
          selectedPeriod={displayedPeriod ?? 'all'}
          refreshKey={reload}
          onSelectSprint={(number) => {
            const value = String(number)
            changePeriod(period === value ? 'all' : value)
          }}
        />

        {dashboard ? (
          <PlanningQualityCard
            projectId={projectId}
            tasks={dashboard.tasks}
            redmineAvailable={dashboard.sources.redmine !== 'not_configured'}
            isSprint={sprintIndex >= 0}
            previousSprint={previousSprint}
            periodLabel={displayedPeriod === 'all' ? 'Весь период' : `Спринт ${displayedPeriod}`}
          />
        ) : (
          <section className="min-w-0 rounded-2xl border border-solid border-panel-border bg-card p-5 shadow-sm">
            <h2 className="m-0 text-[15px] font-bold">Качество планирования</h2>
            <p className="mt-4 text-xs text-caption" role="status">
              {dataError ? 'Нет данных за выбранный период.' : 'Загрузка показателей…'}
            </p>
          </section>
        )}
      </div>

      {dashboard && (
        <StudentWorkloadTable
          projectId={projectId}
          students={dashboard.students}
          gitlabAvailable={dashboard.sources.gitlab !== 'not_configured'}
          redmineAvailable={dashboard.sources.redmine !== 'not_configured'}
        />
      )}
    </section>
  )
}