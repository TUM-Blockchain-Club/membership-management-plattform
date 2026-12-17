import { DashboardMember } from './types'
import { Badge } from '@/components/ui/badge'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Progress } from '@/components/ui/progress'

export function DepartmentBreakdown({ members }: { members: DashboardMember[] }) {
  const departmentCounts = members.reduce((acc: Record<string, number>, m) => {
    if (!m.Department) return acc

    const departments = m.Department.split(',').map((d: string) => d.trim())

    departments.forEach((dept: string) => {
      if (dept && dept.toLowerCase() !== 'unassigned') {
        acc[dept] = (acc[dept] || 0) + 1
      }
    })

    return acc
  }, {})

  const sortedDepts = Object.entries(departmentCounts).sort((a, b) => b[1] - a[1])
  const totalCount = members.filter((m) => m.Department).length

  return (
    <Card className="bg-white/5">
      <CardHeader className="flex-row items-center justify-between gap-3">
        <CardTitle className="text-base sm:text-lg md:text-xl font-bold text-white">Department Distribution</CardTitle>
        <Badge variant="outline" className="text-white/50">
          {sortedDepts.length} departments
        </Badge>
      </CardHeader>
      <CardContent className="flex flex-col gap-2 sm:gap-3">
        {sortedDepts.map(([dept, count]) => (
          <div
            key={dept}
            className="flex items-center justify-between group hover:bg-white/5 rounded-lg p-1.5 sm:p-2 -mx-1.5 sm:-mx-2 transition-colors duration-200"
          >
            <span className="text-white/80 text-sm font-medium truncate flex-1 mr-2">{dept}</span>
            <div className="flex items-center gap-2 sm:gap-3 flex-shrink-0">
              <Progress className="w-16 sm:w-24 md:w-32" value={(count / totalCount) * 100} />
              <span className="text-white font-semibold text-sm w-8 text-right">{count}</span>
            </div>
          </div>
        ))}
      </CardContent>
    </Card>
  )
}

export function StatusBreakdown({ members }: { members: DashboardMember[] }) {
  const statusCounts = members.reduce((acc: Record<string, number>, m) => {
    const status = m.Status || 'Unknown'
    acc[status] = (acc[status] || 0) + 1
    return acc
  }, {})

  const statusOrder = ['Active', 'Honorary', 'Alumni', 'Advisor', 'Passive', 'Left', 'Kicked out']
  const sortedStatuses = Object.entries(statusCounts).sort((a, b) => {
    const aIndex = statusOrder.indexOf(a[0])
    const bIndex = statusOrder.indexOf(b[0])
    if (aIndex !== -1 && bIndex !== -1) return aIndex - bIndex
    if (aIndex !== -1) return -1
    if (bIndex !== -1) return 1
    return b[1] - a[1]
  })

  const totalCount = members.length

  return (
    <Card className="bg-white/5">
      <CardHeader className="flex-row items-center justify-between gap-3">
        <CardTitle className="text-base sm:text-lg md:text-xl font-bold text-white">Member Status</CardTitle>
        <Badge variant="outline" className="text-white/50">
          {totalCount} total
        </Badge>
      </CardHeader>
      <CardContent className="flex flex-col gap-2 sm:gap-3">
        {sortedStatuses.map(([status, count]) => {
          const percentage = ((count / totalCount) * 100).toFixed(1)
          return (
            <div
              key={status}
              className="flex items-center justify-between group hover:bg-white/5 rounded-lg p-1.5 sm:p-2 -mx-1.5 sm:-mx-2 transition-colors duration-200"
            >
              <div className="flex items-center gap-1.5 sm:gap-2 flex-1 min-w-0 mr-2">
                <span className="size-2 shrink-0 rounded-full bg-primary" />
                <span className="text-white/80 text-sm font-medium truncate">{status}</span>
              </div>
              <div className="flex items-center gap-2 sm:gap-3 flex-shrink-0">
                <Progress className="w-16 sm:w-24 md:w-32" value={Number(percentage)} />
                <div className="flex items-center gap-0.5 sm:gap-1">
                  <span className="text-white font-semibold text-sm w-8 text-right">{count}</span>
                  <span className="text-white/60 text-xs w-12 text-right">({percentage}%)</span>
                </div>
              </div>
            </div>
          )
        })}
      </CardContent>
    </Card>
  )
}
