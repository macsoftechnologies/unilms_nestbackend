import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  Put,
  Query,
  Res,
  UnauthorizedException,
} from '@nestjs/common';
import { Response } from 'express';
import * as XLSX from 'xlsx';
import { ApiHeader, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Tenant } from '@prisma/client';
import { CurrentTenant } from '../../common/decorators/current-tenant.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import { Roles } from '../../common/decorators/roles.decorator';
import { sendTabularExport } from '../../common/helpers/export.helper';
import { TeachingMethodsService, TeachingReportFilters } from './teaching-methods.service';
import { PERM_TEACHING_METHODS } from './teaching-methods.constants';

function tenantIdOf(tenant?: Tenant, user?: any): string {
  const id = tenant?.id || user?.tenantId;
  if (!id) throw new UnauthorizedException('Tenant context required.');
  return id;
}

function filtersOf(q: any): TeachingReportFilters {
  return {
    academicYear: q.academicYear || undefined,
    semester: q.semester || undefined,
    departmentId: q.departmentId || undefined,
    programId: q.programId || undefined,
    staffId: q.staffId || undefined,
    subjectId: q.subjectId || undefined,
    from: q.from || undefined,
    to: q.to || undefined,
  };
}

const esc = (v: any) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c] as string));

@ApiTags('Academics: Teaching Methods')
@ApiHeader({ name: 'X-Tenant-Code', description: 'Institution Identifier' })
@Controller('academics/teaching-methods')
export class TeachingMethodsController {
  constructor(private readonly service: TeachingMethodsService) {}

  @Get()
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'FACULTY', 'STAFF')
  @ApiOperation({ summary: 'Active teaching methods of the college (all, with includeInactive=true, for admins)' })
  async list(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any, @Query('includeInactive') includeInactive?: string) {
    const tenantId = tenantIdOf(tenant, user);
    const canManage = Boolean(user?.isOrgAdmin) || ['CAMPUS_ADMIN', 'SUPER_ADMIN'].includes(String(user?.baseRole || user?.role || '').toUpperCase())
      || (Array.isArray(user?.permissions) && user.permissions.includes(PERM_TEACHING_METHODS));
    return this.service.list(tenantId, canManage && String(includeInactive) === 'true');
  }

  @Get('settings')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'FACULTY', 'STAFF')
  @ApiOperation({ summary: 'Whether teaching methods are switched on for the college' })
  async getSettings(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any) {
    return this.service.getSettings(tenantIdOf(tenant, user));
  }

  @Put('settings')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN')
  @ApiOperation({ summary: 'Switch teaching methods on or off for the college' })
  async setSettings(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any, @Body('enabled') enabled: any) {
    return this.service.setSettings(tenantIdOf(tenant, user), enabled, user);
  }

  @Post()
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN')
  @ApiOperation({ summary: 'Add a teaching method (code, name, category, isStudentCentric, sortOrder)' })
  async create(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any, @Body() dto: any) {
    return this.service.create(tenantIdOf(tenant, user), dto, user);
  }

  // Declared before ':id' so "reorder" is not read as an id.
  @Put('reorder')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN')
  @ApiOperation({ summary: 'Re-order teaching methods (ids in the new order)' })
  async reorder(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any, @Body('ids') ids: any) {
    return this.service.reorder(tenantIdOf(tenant, user), ids, user);
  }

  @Put(':id')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN')
  @ApiOperation({ summary: 'Rename, re-categorise, hide or show a teaching method (code fixed once used)' })
  async update(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any, @Param('id') id: string, @Body() dto: any) {
    return this.service.update(tenantIdOf(tenant, user), id, dto, user);
  }

  @Delete(':id')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN')
  @ApiOperation({ summary: 'Delete a teaching method that was never used (used ones can only be hidden)' })
  async remove(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any, @Param('id') id: string) {
    return this.service.remove(tenantIdOf(tenant, user), id, user);
  }

  // ---------------- Reports (Principal, IQAC, admin: college; HOD: own department) ----------------
  @Get('report')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'FACULTY')
  @ApiOperation({ summary: 'Teaching methods report: summary, by method, by teacher and subject, planned vs actual' })
  async report(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any, @Query() q: any) {
    return this.service.report(tenantIdOf(tenant, user), filtersOf(q), user);
  }

  @Get('report/sessions')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'FACULTY')
  @ApiOperation({ summary: 'Paged list of classes with methods, notes and evidence' })
  async reportSessions(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any, @Query() q: any) {
    return this.service.reportSessions(tenantIdOf(tenant, user), { ...filtersOf(q), page: q.page, limit: q.limit, sessionId: q.sessionId }, user);
  }

  @Get('report/summary')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'FACULTY')
  @ApiOperation({ summary: 'This semester: classes, student-centric classes and share (dashboard tile)' })
  async collegeSummary(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any) {
    return this.service.collegeSummary(tenantIdOf(tenant, user), user);
  }

  @Get('report/export')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'FACULTY')
  @ApiOperation({ summary: 'format=xlsx (session list), naac (NAAC 2.3.1 Excel) or naac-pdf (print-ready page to save as PDF)' })
  async export(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any, @Query() q: any, @Res() res: Response) {
    const tenantId = tenantIdOf(tenant, user);
    const f = filtersOf(q);
    const format = String(q.format || 'xlsx').toLowerCase();
    if (format === 'xlsx' || format === 'csv') {
      const rows = await this.service.exportRows(tenantId, f, user);
      return sendTabularExport(res, {
        filename: 'teaching_methods_sessions',
        sheetName: 'Classes',
        format,
        rows,
        columns: [
          { header: 'Date', value: (r: any) => r.date },
          { header: 'Period', value: (r: any) => r.periodNumber },
          { header: 'Subject code', value: (r: any) => r.subjectCode },
          { header: 'Subject', value: (r: any) => r.subjectName },
          { header: 'Section', value: (r: any) => r.section },
          { header: 'Teacher', value: (r: any) => r.teacher },
          { header: 'Topic', value: (r: any) => r.topicTaught },
          { header: 'Teaching methods', value: (r: any) => r.methodsLabel },
          { header: 'Activity note', value: (r: any) => r.activityNote },
          { header: 'Peer teachers', value: (r: any) => (r.peerTeachers || []).map((p: any) => `${p.name} (${p.rollNumber})`).join(', ') },
          { header: 'Evidence files', value: (r: any) => (r.evidenceFiles || []).map((x: any) => x.originalName).join(', ') },
          { header: 'Evidence link', value: (r: any) => r.evidenceLink },
        ],
      });
    }
    if (format === 'naac' || format === 'naac-pdf') {
      const data = await this.service.naacRows(tenantId, f, user);
      if (format === 'naac') {
        const wb = XLSX.utils.book_new();
        const head = [
          ['NAAC Criterion 2.3.1: Student-centric methods'],
          [`Scope: ${data.scope}`],
          [`Period: ${data.period}`],
          [`Generated on: ${data.generatedOn}`],
          [`Classes held: ${data.classesHeld}; with a method recorded: ${data.classesRecorded}; student-centric: ${data.studentCentricClasses} (${data.studentCentricShare}%)`],
          [`Outside class: project-based learning ${data.beyondClass.pblProjects} project(s) by ${data.beyondClass.pblProjectStudents} student(s); group assignments ${data.beyondClass.groupAssignments}; self-study tasks ${data.beyondClass.selfStudyTasks}; problem sets ${data.beyondClass.problemSets}`],
          [],
          ['Method', 'Category', 'Sessions', 'Subjects', 'Teachers', 'Example topics', 'Sessions with evidence', 'Evidence links'],
          ...data.rows.map((r) => [
            r.method, r.category, r.sessions, r.subjects.join(', '), r.teachers.join(', '), r.exampleTopics.join('; '),
            r.evidenceSessions, r.evidence.map((e) => `${e.date} ${e.subjectCode}: ${e.link}`).join('\n'),
          ]),
        ];
        const ws = XLSX.utils.aoa_to_sheet(head);
        ws['!cols'] = [{ wch: 30 }, { wch: 16 }, { wch: 10 }, { wch: 28 }, { wch: 32 }, { wch: 48 }, { wch: 12 }, { wch: 80 }];
        XLSX.utils.book_append_sheet(wb, ws, 'NAAC 2.3.1');
        const buf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
        res.setHeader('Access-Control-Expose-Headers', 'Content-Disposition');
        res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
        res.setHeader('Content-Disposition', 'attachment; filename="NAAC_2.3.1_student_centric_methods.xlsx"');
        return res.send(buf);
      }
      const rowsHtml = data.rows.map((r) => `<tr><td>${esc(r.method)}</td><td>${esc(r.category)}</td><td class="n">${r.sessions}</td><td>${esc(r.subjects.join(', '))}</td><td>${esc(r.teachers.join(', '))}</td><td>${esc(r.exampleTopics.join('; '))}</td><td>${r.evidence.map((e) => `<a href="${esc(e.link)}">${esc(e.date)} ${esc(e.subjectCode)}</a>`).join('<br>') || '—'}</td></tr>`).join('');
      const html = `<!DOCTYPE html><html><head><meta charset="utf-8"><title>NAAC 2.3.1 Student-centric methods</title>
<style>body{font-family:Arial,sans-serif;font-size:11pt;color:#111;margin:24px}h1{font-size:16pt;margin:0 0 4px}p{margin:2px 0}table{border-collapse:collapse;width:100%;margin-top:14px}th,td{border:1px solid #999;padding:5px 6px;vertical-align:top;font-size:10pt}th{background:#eee;text-align:left}td.n{text-align:right}a{color:#1d4ed8}@media print{.noprint{display:none}}</style></head>
<body><h1>NAAC Criterion 2.3.1: Student-centric methods</h1><p>${esc(data.scope)} · ${esc(data.period)} · Generated on ${esc(data.generatedOn)}</p>
<p>Classes held: ${data.classesHeld}; with a method recorded: ${data.classesRecorded}; student-centric: ${data.studentCentricClasses} (${data.studentCentricShare}%)</p>
<p>Outside class: project-based learning ${data.beyondClass.pblProjects} project(s) by ${data.beyondClass.pblProjectStudents} student(s); group assignments ${data.beyondClass.groupAssignments}; self-study tasks ${data.beyondClass.selfStudyTasks}; problem sets ${data.beyondClass.problemSets}</p>
<table><thead><tr><th>Method</th><th>Category</th><th>Sessions</th><th>Subjects</th><th>Teachers</th><th>Example topics</th><th>Evidence</th></tr></thead><tbody>${rowsHtml || '<tr><td colspan="7">No student-centric classes in this period.</td></tr>'}</tbody></table>
<p class="noprint" style="margin-top:14px;color:#555">Use your browser's Print and choose "Save as PDF".</p></body></html>`;
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'");
      return res.send(html);
    }
    throw new BadRequestException('format must be xlsx, naac or naac-pdf.');
  }
}

@ApiTags('Faculty: Teaching Methods')
@ApiHeader({ name: 'X-Tenant-Code', description: 'Institution Identifier' })
@Controller('faculty')
export class FacultyTeachingController {
  constructor(private readonly service: TeachingMethodsService) {}

  @Patch('sessions/:id/teaching')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'FACULTY')
  @ApiOperation({ summary: 'Change method, note, evidence or peer teachers of a class (teacher: 7 days; HOD/admin: any time)' })
  async updateTeaching(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any, @Param('id') id: string, @Body() dto: any) {
    return this.service.updateSessionTeaching(tenantIdOf(tenant, user), id, {
      teachingMethodCodes: dto?.teachingMethodCodes,
      activityNote: dto?.activityNote,
      evidenceFileIds: dto?.evidenceFileIds,
      peerTeacherStudentIds: dto?.peerTeacherStudentIds,
    }, user);
  }

  @Get('teaching-methods/my-summary')
  @Roles('CAMPUS_ADMIN', 'SUPER_ADMIN', 'FACULTY')
  @ApiOperation({ summary: "Teacher's own counts this semester (and the HOD's department)" })
  async mySummary(@CurrentTenant() tenant: Tenant, @CurrentUser() user: any) {
    return this.service.mySummary(tenantIdOf(tenant, user), user);
  }
}
